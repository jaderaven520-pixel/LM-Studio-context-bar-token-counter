# LM Studio Token Bar - installs the token-tracker plugin permanently,
# so it starts with LM Studio (no terminal needed). Needs Node.js (npm).
#   powershell -ExecutionPolicy Bypass -File scripts\install-plugin.ps1
# Optional: -LMStudioHome "D:\lmstudio"  if your LM Studio data folder is elsewhere.

param([string]$LMStudioHome = "")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$src  = Join-Path $root "plugin"

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Host "Node.js is not installed. Install the LTS version from https://nodejs.org, then run this again." -ForegroundColor Red
    exit 1
}

# LM Studio's data folder (where plugins live). It can be moved; LM Studio then
# writes its location to %USERPROFILE%\.lmstudio-home-pointer.
if (-not $LMStudioHome) {
    $pointer = Join-Path $env:USERPROFILE ".lmstudio-home-pointer"
    $LMStudioHome = if (Test-Path $pointer) { (Get-Content $pointer -Raw).Trim() } else { Join-Path $env:USERPROFILE ".lmstudio" }
}
if (-not (Test-Path $LMStudioHome)) {
    Write-Host "Could not find LM Studio's data folder ($LMStudioHome). Open LM Studio once, or run again with -LMStudioHome." -ForegroundColor Red
    exit 1
}

$dest = Join-Path $LMStudioHome "extensions\plugins\local\token-tracker"
Write-Host "Installing the token-tracker plugin to $dest"
if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $dest ".lmstudio") -Force | Out-Null
foreach ($f in "manifest.json", "package.json", "package-lock.json") { Copy-Item (Join-Path $src $f) $dest }
Copy-Item (Join-Path $src "src") $dest -Recurse
Copy-Item (Join-Path $src "dist\production.js") (Join-Path $dest ".lmstudio\production.js")
$utf8 = New-Object Text.UTF8Encoding($false)
[IO.File]::WriteAllText((Join-Path $dest "install-state.json"), "{""by"":""bundled-v1"",""at"":$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())}", $utf8)

Push-Location $dest
try { npm install --omit=dev --no-audit --no-fund } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { Write-Host "npm install failed (see above)." -ForegroundColor Red; exit 1 }

Write-Host "Plugin installed. Restart LM Studio and turn on 'token-tracker' in your chat's plugins." -ForegroundColor Green
