//! Google Drive v3 backend for the Tauri build.
//!
//! Mirrors `electron/drive/{auth,api,ipc}.ts`: an installed-app PKCE flow with a
//! loopback redirect, tokens cached in a private file under the app data dir,
//! and files stored flat in Drive's hidden `appDataFolder`. The renderer-side
//! sync code is shared, so this module only needs to honour the `window.api`
//! contract declared in `src/types/electron.d.ts`.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use reqwest::header;
use reqwest::{Client, Method, Response, StatusCode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::ipc::{InvokeBody, Request as IpcRequest, Response as IpcResponse};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use url::Url;

use super::header_string;

const AUTH_ENDPOINT: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT: &str = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT: &str = "https://oauth2.googleapis.com/revoke";
const ABOUT_ENDPOINT: &str = "https://www.googleapis.com/drive/v3/about";
const API: &str = "https://www.googleapis.com/drive/v3";
const UPLOAD_API: &str = "https://www.googleapis.com/upload/drive/v3";
const SCOPE: &str = "https://www.googleapis.com/auth/drive.appdata";
/// How long a sign-in attempt may wait for the loopback callback. Clicking
/// Connect again cancels the stale attempt before starting a new one.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveStatus {
    pub connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFileMeta {
    pub id: String,
    pub name: String,
    #[serde(rename = "mimeType")]
    pub mime_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadResult {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAuth {
    refresh_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    access_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    account: Option<String>,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: u64,
    #[serde(default)]
    refresh_token: Option<String>,
}

#[derive(Deserialize)]
struct ListResponse {
    #[serde(default)]
    files: Option<Vec<DriveFileMeta>>,
    #[serde(default)]
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
struct ApiError {
    error: Option<ApiErrorDetail>,
}

#[derive(Deserialize)]
struct ApiErrorDetail {
    message: Option<String>,
}

/// Tokens never leave the main process; the renderer only sees status/email.
static AUTH: OnceLock<Mutex<Option<StoredAuth>>> = OnceLock::new();
static CONNECTING: AtomicBool = AtomicBool::new(false);
static PENDING_CANCEL: OnceLock<Mutex<Option<Arc<AtomicBool>>>> = OnceLock::new();

fn auth_slot() -> &'static Mutex<Option<StoredAuth>> {
    AUTH.get_or_init(|| Mutex::new(None))
}

fn pending_cancel() -> &'static Mutex<Option<Arc<AtomicBool>>> {
    PENDING_CANCEL.get_or_init(|| Mutex::new(None))
}

fn client_id() -> String {
    std::env::var("GOOGLE_CLIENT_ID")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            option_env!("GOOGLE_CLIENT_ID")
                .map(str::to_string)
                .filter(|value| !value.is_empty())
        })
        .unwrap_or_default()
}

fn client_secret() -> String {
    std::env::var("GOOGLE_CLIENT_SECRET")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            option_env!("GOOGLE_CLIENT_SECRET")
                .map(str::to_string)
                .filter(|value| !value.is_empty())
        })
        .unwrap_or_default()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn auth_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("drive-auth.json"))
}

/// Write with owner-only permissions on Unix; Windows inherits the user's
/// profile ACL. This is the Tauri equivalent of Electron's encrypted store —
/// tokens are never exposed to the renderer.
fn write_private(path: &PathBuf, contents: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        file.write_all(contents)
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, contents)
    }
}

fn persist_auth(app: &AppHandle, auth: &StoredAuth) -> Result<(), String> {
    let json = serde_json::to_vec(auth).map_err(|error| error.to_string())?;
    write_private(&auth_file(app)?, &json).map_err(|error| error.to_string())
}

fn load_auth(app: &AppHandle) -> Result<Option<StoredAuth>, String> {
    let mut slot = auth_slot().lock().map_err(|error| error.to_string())?;
    if let Some(auth) = slot.as_ref() {
        return Ok(Some(auth.clone()));
    }
    let bytes = match std::fs::read(auth_file(app)?) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    // A corrupted store is treated as signed out rather than blocking startup.
    let auth = serde_json::from_slice::<StoredAuth>(&bytes).ok();
    *slot = auth.clone();
    Ok(auth)
}

fn save_auth(app: &AppHandle, auth: &StoredAuth) -> Result<(), String> {
    {
        let mut slot = auth_slot().lock().map_err(|error| error.to_string())?;
        *slot = Some(auth.clone());
    }
    persist_auth(app, &auth)
}

fn status_of(auth: Option<&StoredAuth>) -> DriveStatus {
    DriveStatus {
        connected: auth.is_some(),
        account: auth.and_then(|auth| auth.account.clone()),
    }
}

fn clear_access_token(app: &AppHandle) -> Result<(), String> {
    let updated = {
        let mut slot = auth_slot().lock().map_err(|error| error.to_string())?;
        match slot.as_mut() {
            Some(auth) if auth.access_token.is_some() => {
                auth.access_token = None;
                Some(auth.clone())
            }
            _ => None,
        }
    };
    if let Some(auth) = updated {
        persist_auth(app, &auth)?;
    }
    Ok(())
}

/// Exchange/refresh helper shared by sign-in and token refresh.
async fn token_request(params: Vec<(&str, String)>) -> Result<TokenResponse, String> {
    // Drop the serializer before awaiting: its encoder closure makes the
    // command future !Send if it stays alive across the request.
    let body = {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        for (key, value) in params {
            form.append_pair(key, &value);
        }
        if !client_secret().is_empty() {
            form.append_pair("client_secret", &client_secret());
        }
        form.finish()
    };
    let client = Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .post(TOKEN_ENDPOINT)
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|error| format!("Google token exchange failed: {error}"))?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let detail = serde_json::from_str::<ApiError>(&body)
            .ok()
            .and_then(|error| error.error)
            .and_then(|error| error.message)
            .map(|message| format!(": {message}"))
            .or_else(|| {
                serde_json::from_str::<serde_json::Value>(&body)
                    .ok()
                    .and_then(|value| {
                        value
                            .get("error_description")
                            .and_then(|value| value.as_str())
                            .map(str::to_string)
                    })
                    .map(|message| format!(": {message}"))
            })
            .unwrap_or_default();
        return Err(format!("Google token exchange failed ({status}{detail})."));
    }
    serde_json::from_str(&body)
        .map_err(|error| format!("Google token exchange returned an invalid response: {error}"))
}

/// Valid (refreshed if needed) access token for Drive API calls.
async fn access_token(app: &AppHandle) -> Result<String, String> {
    let now = now_ms();
    let refresh_token = {
        let slot = auth_slot().lock().map_err(|error| error.to_string())?;
        let auth = slot.as_ref().ok_or("Google Drive is not connected.")?;
        if let (Some(token), Some(expires_at)) = (&auth.access_token, auth.expires_at) {
            if now < expires_at.saturating_sub(60_000) {
                return Ok(token.clone());
            }
        }
        auth.refresh_token.clone()
    };
    let tokens = token_request(vec![
        ("client_id", client_id()),
        ("refresh_token", refresh_token),
        ("grant_type", "refresh_token".to_string()),
    ])
    .await?;
    let updated = {
        let mut slot = auth_slot().lock().map_err(|error| error.to_string())?;
        let auth = slot.as_mut().ok_or("Google Drive is not connected.")?;
        auth.access_token = Some(tokens.access_token.clone());
        auth.expires_at = Some(now + tokens.expires_in.saturating_mul(1000));
        auth.clone()
    };
    persist_auth(app, &updated)?;
    Ok(tokens.access_token)
}

/// Authorized Drive request; refreshes the access token once on a 401.
async fn drive_request(
    app: &AppHandle,
    method: Method,
    url: String,
    headers: Vec<(&'static str, String)>,
    content_type: Option<String>,
    body: Option<Vec<u8>>,
    timeout: Duration,
) -> Result<Response, String> {
    let client = Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|error| error.to_string())?;
    for attempt in 0..2 {
        let mut request = client
            .request(method.clone(), &url)
            .bearer_auth(access_token(app).await?);
        for (name, value) in &headers {
            request = request.header(*name, value.clone());
        }
        if let Some(content_type) = &content_type {
            request = request.header(header::CONTENT_TYPE, content_type.clone());
        }
        if let Some(body) = &body {
            request = request.body(body.clone());
        }
        let response = request
            .send()
            .await
            .map_err(|error| format!("Drive request failed: {error}"))?;
        if response.status() == StatusCode::UNAUTHORIZED && attempt == 0 {
            clear_access_token(app)?;
            continue;
        }
        return Ok(response);
    }
    Err("Drive request failed after refreshing the access token.".into())
}

async fn ensure_ok(response: Response, action: &str) -> Result<Response, String> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let body = response.text().await.unwrap_or_default();
    let detail = serde_json::from_str::<ApiError>(&body)
        .ok()
        .and_then(|error| error.error)
        .and_then(|error| error.message)
        .map(|message| format!(": {message}"))
        .unwrap_or_default();
    Err(format!("Could not {action} ({status}{detail})."))
}

async fn list_files(app: &AppHandle) -> Result<Vec<DriveFileMeta>, String> {
    let mut files = Vec::new();
    let mut page_token: Option<String> = None;
    loop {
        let mut url = Url::parse(&format!("{API}/files")).map_err(|error| error.to_string())?;
        url.query_pairs_mut()
            .append_pair("q", "'appDataFolder' in parents and trashed = false")
            .append_pair("spaces", "appDataFolder")
            .append_pair(
                "fields",
                "nextPageToken, files(id, name, mimeType, modifiedTime, size)",
            )
            .append_pair("pageSize", "1000");
        if let Some(page_token) = &page_token {
            url.query_pairs_mut().append_pair("pageToken", page_token);
        }
        let response = drive_request(
            app,
            Method::GET,
            url.to_string(),
            vec![],
            None,
            None,
            Duration::from_secs(60),
        )
        .await?;
        let response = ensure_ok(response, "list Drive files").await?;
        let body = response.text().await.map_err(|error| error.to_string())?;
        let page: ListResponse =
            serde_json::from_str(&body).map_err(|error| error.to_string())?;
        files.extend(page.files.unwrap_or_default());
        page_token = page.next_page_token;
        if page_token.is_none() {
            break;
        }
    }
    Ok(files)
}

/// Create or patch a file via a resumable upload session, like Electron does.
async fn upload_file(
    app: &AppHandle,
    name: String,
    mime_type: String,
    bytes: Vec<u8>,
    file_id: Option<String>,
) -> Result<UploadResult, String> {
    let endpoint = match &file_id {
        Some(file_id) => format!("{UPLOAD_API}/files/{file_id}"),
        None => format!("{UPLOAD_API}/files"),
    };
    let mut url = Url::parse(&endpoint).map_err(|error| error.to_string())?;
    url.query_pairs_mut()
        .append_pair("uploadType", "resumable")
        .append_pair("fields", "id, modifiedTime");

    let action = if file_id.is_some() {
        "update a Drive file"
    } else {
        "upload to Drive"
    };
    let (method, metadata) = if let Some(_) = &file_id {
        (Method::PATCH, None)
    } else {
        let json = serde_json::json!({
            "name": name,
            "mimeType": mime_type,
            "parents": ["appDataFolder"],
        })
        .to_string();
        (Method::POST, Some(json))
    };
    let init = drive_request(
        app,
        method,
        url.to_string(),
        vec![
            ("x-upload-content-type", mime_type.clone()),
            ("x-upload-content-length", bytes.len().to_string()),
        ],
        metadata
            .as_ref()
            .map(|_| "application/json; charset=UTF-8".to_string()),
        metadata.map(String::into_bytes),
        Duration::from_secs(60),
    )
    .await?;
    let init = ensure_ok(init, action).await?;
    let location = init
        .headers()
        .get(header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
        .ok_or("Google Drive did not return an upload session.")?;

    let response = drive_request(
        app,
        Method::PUT,
        location,
        vec![],
        Some(mime_type),
        Some(bytes),
        Duration::from_secs(300),
    )
    .await?;
    let response = ensure_ok(response, action).await?;
    let body = response.text().await.map_err(|error| error.to_string())?;
    serde_json::from_str(&body).map_err(|error| error.to_string())
}

async fn download_file(app: &AppHandle, file_id: &str) -> Result<Vec<u8>, String> {
    let mut url =
        Url::parse(&format!("{API}/files/{file_id}")).map_err(|error| error.to_string())?;
    url.query_pairs_mut().append_pair("alt", "media");
    let response = drive_request(
        app,
        Method::GET,
        url.to_string(),
        vec![],
        None,
        None,
        Duration::from_secs(120),
    )
    .await?;
    let response = ensure_ok(response, "download from Drive").await?;
    Ok(response
        .bytes()
        .await
        .map_err(|error| error.to_string())?
        .to_vec())
}

async fn delete_file(app: &AppHandle, file_id: &str) -> Result<(), String> {
    let url = format!("{API}/files/{file_id}");
    let response = drive_request(
        app,
        Method::DELETE,
        url,
        vec![],
        None,
        None,
        Duration::from_secs(60),
    )
    .await?;
    if response.status() == StatusCode::NOT_FOUND || response.status().is_success() {
        return Ok(());
    }
    ensure_ok(response, "delete from Drive").await?;
    Ok(())
}

fn random_urlsafe(length: usize) -> Result<String, String> {
    let mut bytes = vec![0u8; length];
    getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

struct Callback {
    code: Option<String>,
    error: Option<String>,
}

fn respond(stream: &mut TcpStream, status: u16, message: &str) {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        _ => "Not Found",
    };
    let body = format!(
        "<!doctype html><meta charset=\"utf-8\"><title>Ramses Studio</title>\
         <body style=\"font-family:system-ui;background:#11131a;color:#e8eaff;\
         display:grid;place-items:center;height:100vh\"><p>{message}</p></body>"
    );
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

/// Serve the loopback redirect. Ignores favicon/preconnect noise so it cannot
/// hijack the flow, and honours the cancellation flag on timeout.
fn wait_for_callback(
    listener: TcpListener,
    port: u16,
    expected_state: &str,
    cancel: Arc<AtomicBool>,
) -> Result<Callback, String> {
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let deadline = Instant::now() + CONNECT_TIMEOUT;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("Google sign-in was cancelled.".into());
        }
        if Instant::now() >= deadline {
            return Err("Google sign-in timed out. Please try again.".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buffer = [0u8; 8192];
                let read = match stream.read(&mut buffer) {
                    Ok(read) => read,
                    Err(_) => {
                        respond(&mut stream, 400, "Bad request");
                        continue;
                    }
                };
                let target = String::from_utf8_lossy(&buffer[..read])
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("/")
                    .to_string();
                let url = Url::parse(&format!("http://127.0.0.1:{port}{target}"))
                    .or_else(|_| Url::parse(&format!("http://127.0.0.1:{port}")));
                let url = match url {
                    Ok(url) => url,
                    Err(_) => {
                        respond(&mut stream, 400, "Bad request");
                        continue;
                    }
                };
                let mut state = None;
                let mut code = None;
                let mut error = None;
                for (key, value) in url.query_pairs() {
                    match key.as_ref() {
                        "state" => state = Some(value.into_owned()),
                        "code" => code = Some(value.into_owned()),
                        "error" => error = Some(value.into_owned()),
                        _ => {}
                    }
                }
                // Ignore unrelated requests so they cannot settle the flow.
                if state.is_none() && code.is_none() && error.is_none() {
                    respond(&mut stream, 404, "Not found");
                    continue;
                }
                if state.as_deref() != Some(expected_state) {
                    respond(
                        &mut stream,
                        400,
                        "Sign-in could not be verified (state mismatch). You can close this window.",
                    );
                    return Err("Google sign-in could not be verified.".into());
                }
                if let Some(error) = error {
                    respond(&mut stream, 200, "Sign-in failed. You can close this window.");
                    return Ok(Callback {
                        code: None,
                        error: Some(error),
                    });
                }
                match code {
                    Some(code) => {
                        respond(
                            &mut stream,
                            200,
                            "Signed in. You can close this window and return to Ramses Studio.",
                        );
                        return Ok(Callback {
                            code: Some(code),
                            error: None,
                        });
                    }
                    None => {
                        respond(&mut stream, 400, "Missing authorization code.");
                        return Err("Google did not return an authorization code.".into());
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(error) => return Err(format!("Could not receive the Google callback: {error}")),
        }
    }
}

async fn account_email(access_token: &str) -> Result<String, String> {
    let mut url = Url::parse(ABOUT_ENDPOINT).map_err(|error| error.to_string())?;
    url.query_pairs_mut().append_pair("fields", "user");
    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(url)
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err("Could not read the Google account email.".into());
    }
    let body = response.text().await.map_err(|error| error.to_string())?;
    let value: serde_json::Value =
        serde_json::from_str(&body).map_err(|error| error.to_string())?;
    value
        .get("user")
        .and_then(|user| user.get("emailAddress"))
        .and_then(|email| email.as_str())
        .map(str::to_string)
        .ok_or_else(|| "Google did not return an account email.".into())
}

async fn connect(app: &AppHandle) -> Result<DriveStatus, String> {
    if let Some(auth) = load_auth(app)? {
        return Ok(status_of(Some(&auth)));
    }
    // A second Connect click abandons the previous browser window instead of
    // forcing the user to wait for its timeout.
    let previous = pending_cancel()
        .lock()
        .map_err(|error| error.to_string())?
        .clone();
    if let Some(cancel) = previous {
        cancel.store(true, Ordering::Relaxed);
        for _ in 0..40 {
            if !CONNECTING.load(Ordering::SeqCst) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    if CONNECTING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("A Google sign-in is already in progress.".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut pending = pending_cancel().lock().map_err(|error| error.to_string())?;
        *pending = Some(cancel.clone());
    }
    let result = connect_inner(app, cancel).await;
    CONNECTING.store(false, Ordering::SeqCst);
    {
        let mut pending = pending_cancel().lock().map_err(|error| error.to_string())?;
        *pending = None;
    }
    result
}

async fn connect_inner(app: &AppHandle, cancel: Arc<AtomicBool>) -> Result<DriveStatus, String> {
    let client_id = client_id();
    if client_id.is_empty() {
        return Err("Google Drive is missing its client configuration.".into());
    }
    let state = random_urlsafe(16)?;
    let verifier = random_urlsafe(64)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|error| format!("Could not start the Google sign-in listener: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}");

    let mut url = Url::parse(AUTH_ENDPOINT).map_err(|error| error.to_string())?;
    url.query_pairs_mut()
        .append_pair("client_id", &client_id)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", SCOPE)
        .append_pair("state", &state)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        // Guarantees a refresh token even if the user granted access before.
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent");
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|error| format!("Could not open a browser for Google sign-in: {error}"))?;

    let (sender, receiver) = tokio::sync::oneshot::channel();
    let waiter_cancel = cancel.clone();
    let waiter_state = state.clone();
    tokio::task::spawn_blocking(move || {
        let result = wait_for_callback(listener, port, &waiter_state, waiter_cancel);
        let _ = sender.send(result);
    });
    let callback = match tokio::time::timeout(CONNECT_TIMEOUT, receiver).await {
        Ok(Ok(callback)) => callback?,
        Ok(Err(_)) => return Err("Google sign-in was cancelled.".into()),
        Err(_) => {
            cancel.store(true, Ordering::Relaxed);
            return Err("Google sign-in timed out. Please try again.".into());
        }
    };
    if let Some(error) = callback.error {
        return Err(format!("Google sign-in failed: {error}."));
    }
    let code = callback
        .code
        .ok_or("Google did not return an authorization code.")?;

    let tokens = token_request(vec![
        ("code", code),
        ("client_id", client_id),
        ("redirect_uri", redirect_uri),
        ("grant_type", "authorization_code".to_string()),
        ("code_verifier", verifier),
    ])
    .await?;
    let refresh_token = tokens
        .refresh_token
        .ok_or("Google did not return a refresh token. Try connecting again.")?;
    let mut auth = StoredAuth {
        refresh_token,
        access_token: Some(tokens.access_token.clone()),
        expires_at: Some(now_ms() + tokens.expires_in.saturating_mul(1000)),
        account: None,
    };
    // The email is cosmetic; never fail a sign-in just because it is missing.
    if let Ok(email) = account_email(&tokens.access_token).await {
        auth.account = Some(email);
    }
    save_auth(app, &auth)?;
    Ok(status_of(Some(&auth)))
}

async fn disconnect(app: &AppHandle) -> Result<(), String> {
    let previous = {
        let mut slot = auth_slot().lock().map_err(|error| error.to_string())?;
        slot.take()
    };
    match std::fs::remove_file(auth_file(app)?) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    if let Some(auth) = previous {
        let body = {
            let mut form = url::form_urlencoded::Serializer::new(String::new());
            form.append_pair("token", &auth.refresh_token);
            form.finish()
        };
        let client = Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|error| error.to_string())?;
        let _ = client
            .post(REVOKE_ENDPOINT)
            .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(body)
            .send()
            .await;
    }
    Ok(())
}

// --- window.api commands -------------------------------------------------

#[tauri::command]
pub fn drive_status(app: AppHandle) -> Result<DriveStatus, String> {
    Ok(status_of(load_auth(&app)?.as_ref()))
}

#[tauri::command]
pub async fn drive_connect(app: AppHandle) -> Result<DriveStatus, String> {
    connect(&app).await
}

#[tauri::command]
pub async fn drive_disconnect(app: AppHandle) -> Result<(), String> {
    disconnect(&app).await
}

#[tauri::command]
pub async fn drive_list(app: AppHandle) -> Result<Vec<DriveFileMeta>, String> {
    list_files(&app).await
}

#[tauri::command]
pub async fn drive_upload(app: AppHandle, request: IpcRequest<'_>) -> Result<UploadResult, String> {
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        _ => return Err("Invalid file data.".into()),
    };
    let name = header_string(&request, "x-name").ok_or("Invalid file name.")?;
    let mime_type = header_string(&request, "x-mime-type").ok_or("Invalid file type.")?;
    if name.trim().is_empty() {
        return Err("Invalid file name.".into());
    }
    if mime_type.trim().is_empty() {
        return Err("Invalid file type.".into());
    }
    let file_id = header_string(&request, "x-file-id").filter(|value| !value.is_empty());
    upload_file(&app, name, mime_type, bytes, file_id).await
}

#[tauri::command]
pub async fn drive_download(app: AppHandle, file_id: String) -> Result<IpcResponse, String> {
    if file_id.trim().is_empty() {
        return Err("Invalid file id.".into());
    }
    Ok(IpcResponse::new(
        download_file(&app, &file_id).await?,
    ))
}

#[tauri::command]
pub async fn drive_delete(app: AppHandle, file_id: String) -> Result<(), String> {
    if file_id.trim().is_empty() {
        return Err("Invalid file id.".into());
    }
    delete_file(&app, &file_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn simulate_callback(query: &str) -> Result<Callback, String> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let waiter = std::thread::spawn(move || {
            wait_for_callback(listener, port, "expected", Arc::new(AtomicBool::new(false)))
        });
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream
            .write_all(format!("GET /?{query} HTTP/1.1\r\nHost: localhost\r\n\r\n").as_bytes())
            .unwrap();
        let result = waiter.join().unwrap();
        let mut response = String::new();
        let _ = stream.read_to_string(&mut response);
        result
    }

    #[test]
    fn accepts_matching_state_and_code() {
        let callback = simulate_callback("state=expected&code=the-code").unwrap();
        assert_eq!(callback.code.as_deref(), Some("the-code"));
        assert!(callback.error.is_none());
    }

    #[test]
    fn rejects_mismatched_state() {
        assert!(simulate_callback("state=other&code=the-code").is_err());
    }

    #[test]
    fn surfaces_oauth_errors() {
        let callback = simulate_callback("state=expected&error=access_denied").unwrap();
        assert_eq!(callback.error.as_deref(), Some("access_denied"));
        assert!(callback.code.is_none());
    }

    #[test]
    fn pkce_challenge_matches_rfc_example() {
        // RFC 7636 Appendix B vectors.
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }
}
