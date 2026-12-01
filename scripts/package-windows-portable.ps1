$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$releaseDirectory = Join-Path $repoRoot 'src-tauri/target/release'
$executablePath = Join-Path $releaseDirectory 'ramses-studio.exe'
$bundleDirectory = Join-Path $releaseDirectory 'bundle/portable'

if (-not (Test-Path -LiteralPath $executablePath -PathType Leaf)) {
    throw "Windows executable not found: $executablePath"
}

New-Item -ItemType Directory -Force -Path $bundleDirectory | Out-Null
$stagingDirectory = Join-Path ([System.IO.Path]::GetTempPath()) "ramses-studio-portable-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $stagingDirectory | Out-Null

try {
    Copy-Item -LiteralPath $executablePath -Destination $stagingDirectory
    Get-ChildItem -LiteralPath $releaseDirectory -Filter '*.dll' -File |
        Copy-Item -Destination $stagingDirectory

    @'
Ramses Studio portable build (Windows x64)

Extract all files and run ramses-studio.exe. No installation is required.
The Microsoft Edge WebView2 Runtime must already be installed. It is included
with Windows 11 and most Windows 10 systems; if it is missing, install it from
Microsoft before launching the app.

The audio separation model is downloaded on first use and is not included in
this archive.
'@ | Set-Content -LiteralPath (Join-Path $stagingDirectory 'README.txt') -Encoding utf8

    $archivePath = Join-Path $bundleDirectory 'Ramses-Studio-windows-portable-x64.zip'
    Compress-Archive -Path (Join-Path $stagingDirectory '*') -DestinationPath $archivePath -Force
    Write-Output "Created portable Windows archive: $archivePath"
}
finally {
    Remove-Item -LiteralPath $stagingDirectory -Recurse -Force
}