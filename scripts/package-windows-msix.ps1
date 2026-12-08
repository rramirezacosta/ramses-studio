$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$releaseDirectory = Join-Path $repoRoot 'src-tauri/target/release'
$executablePath = Join-Path $releaseDirectory 'ramses-studio.exe'
$bundleDirectory = Join-Path $releaseDirectory 'bundle/msix'
$tauriConfig = Get-Content -LiteralPath (Join-Path $repoRoot 'src-tauri/tauri.conf.json') -Raw |
    ConvertFrom-Json

if (-not (Test-Path -LiteralPath $executablePath -PathType Leaf)) {
    throw "Windows executable not found: $executablePath"
}

$version = [string]$tauriConfig.version
if ($version -match '^\d+\.\d+\.\d+$') {
    $packageVersion = "$version.0"
} elseif ($version -match '^\d+\.\d+\.\d+\.\d+$') {
    $packageVersion = $version
} else {
    throw "Tauri version '$version' cannot be used as an MSIX package version."
}

$sdkBin = 'C:\Program Files (x86)\Windows Kits\10\bin'
$makeAppx = Get-ChildItem -LiteralPath $sdkBin -Directory |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
    Sort-Object { [version]$_.Name } -Descending |
    ForEach-Object { Join-Path $_.FullName 'x64\makeappx.exe' } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
    Select-Object -First 1

if (-not $makeAppx) {
    throw "makeappx.exe not found under the Windows SDK directory '$sdkBin'."
}

New-Item -ItemType Directory -Force -Path $bundleDirectory | Out-Null
$stagingDirectory = Join-Path ([System.IO.Path]::GetTempPath()) "ramses-studio-msix-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $stagingDirectory | Out-Null

try {
    Copy-Item -LiteralPath $executablePath -Destination $stagingDirectory
    Get-ChildItem -LiteralPath $releaseDirectory -Filter '*.dll' -File |
        Copy-Item -Destination $stagingDirectory

    $assetsDirectory = Join-Path $stagingDirectory 'Assets'
    New-Item -ItemType Directory -Path $assetsDirectory | Out-Null
    Add-Type -AssemblyName System.Drawing
    $sourceIcon = [System.Drawing.Image]::FromFile((Join-Path $repoRoot 'src-tauri/icons/128x128@2x.png'))
    try {
        foreach ($asset in @(
            @{ Name = 'StoreLogo.png'; Size = 50 },
            @{ Name = 'Square44x44Logo.png'; Size = 44 },
            @{ Name = 'Square150x150Logo.png'; Size = 150 }
        )) {
            $bitmap = [System.Drawing.Bitmap]::new($asset.Size, $asset.Size)
            $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
            try {
                $graphics.Clear([System.Drawing.Color]::Transparent)
                $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.DrawImage($sourceIcon, 0, 0, $asset.Size, $asset.Size)
                $bitmap.Save((Join-Path $assetsDirectory $asset.Name), [System.Drawing.Imaging.ImageFormat]::Png)
            } finally {
                $graphics.Dispose()
                $bitmap.Dispose()
            }
        }
    } finally {
        $sourceIcon.Dispose()
    }

    $manifest = @'
<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10" xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10" xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities" IgnorableNamespaces="uap rescap">
  <Identity Name="com.ramses.multistem" Publisher="CN=Rodolfo Ramirez Acosta" Version="__VERSION__" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>Ramses Studio</DisplayName>
    <PublisherDisplayName>Rodolfo Ramirez Acosta</PublisherDisplayName>
    <Logo>Assets\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Applications>
    <Application Id="RamsesStudio" Executable="ramses-studio.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="Ramses Studio" Description="Local audio stem separation and practice" BackgroundColor="#11131A" Square150x150Logo="Assets\Square150x150Logo.png" Square44x44Logo="Assets\Square44x44Logo.png" />
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
    <Capability Name="internetClient" />
  </Capabilities>
</Package>
'@
    $manifest.Replace('__VERSION__', $packageVersion) |
        Set-Content -LiteralPath (Join-Path $stagingDirectory 'AppxManifest.xml') -Encoding utf8

    $packagePath = Join-Path $bundleDirectory "Ramses-Studio-$packageVersion-x64.msix"
    & $makeAppx pack /d $stagingDirectory /p $packagePath /o
    if ($LASTEXITCODE -ne 0) {
        throw "makeappx.exe failed with exit code $LASTEXITCODE."
    }

    Write-Output "Created unsigned MSIX package: $packagePath"
} finally {
    Remove-Item -LiteralPath $stagingDirectory -Recurse -Force
}