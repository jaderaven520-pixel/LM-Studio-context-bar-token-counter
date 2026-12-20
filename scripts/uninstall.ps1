# LM Studio Token Bar - uninstaller. Puts LM Studio back exactly as it was
# and removes the token-tracker plugin.
# Your numbers in %USERPROFILE%\TokenTracker are NOT deleted.
#   powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1  (or double-click uninstall.bat)

param([string]$LMStudioDir = "", [string]$LMStudioHome = "")
$ErrorActionPreference = "Stop"

$candidates = @()
if ($LMStudioDir) { $candidates += $LMStudioDir }
$candidates += "$env:LOCALAPPDATA\Programs\LM Studio", "$env:ProgramFiles\LM Studio", "${env:ProgramFiles(x86)}\LM Studio"
$res = $candidates | ForEach-Object { Join-Path $_ "resources" } | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $res) { Write-Host "Could not find LM Studio. Use -LMStudioDir." -ForegroundColor Red; exit 1 }

Get-Process -Name "LM Studio" -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2

# In-place patch (newer LM Studio): put LM Studio's own package.json back.
if (Test-Path "$res\app\package.tokbar-orig.json") {
    Copy-Item "$res\app\package.tokbar-orig.json" "$res\app\package.json" -Force
    Remove-Item "$res\app\package.tokbar-orig.json" -Force
    if (Test-Path "$res\app\tokbar-main.cjs") { Remove-Item "$res\app\tokbar-main.cjs" -Force }
}
if (Test-Path "$res\app") {
    $isHook = $false
    try { $isHook = ((Get-Content "$res\app\package.json" -Raw | ConvertFrom-Json).main -eq "tokbar-main.cjs") } catch {}
    if ($isHook) { Remove-Item "$res\app" -Recurse -Force }
}
# Folder layout (newer LM Studio): put the original app folder back.
if ((Test-Path "$res\app-orig\package.json") -and -not (Test-Path "$res\app")) {
    Rename-Item "$res\app-orig" "app"
}
if ((Test-Path "$res\app-orig.asar") -and -not (Test-Path "$res\app.asar")) {
    Rename-Item "$res\app-orig.asar" "app.asar"
}
if ((Test-Path "$res\app-orig.asar.unpacked") -and -not (Test-Path "$res\app.asar.unpacked")) {
    Rename-Item "$res\app-orig.asar.unpacked" "app.asar.unpacked"
}
# Remove the token-tracker plugin.
if (-not $LMStudioHome) {
    $pointer = Join-Path $env:USERPROFILE ".lmstudio-home-pointer"
    $LMStudioHome = if (Test-Path $pointer) { (Get-Content $pointer -Raw).Trim() } else { Join-Path $env:USERPROFILE ".lmstudio" }
}
$pluginDir = Join-Path $LMStudioHome "extensions\plugins\local\token-tracker"
if (Test-Path $pluginDir) { Remove-Item $pluginDir -Recurse -Force; Write-Host "Removed the token-tracker plugin." }
# Tell the plugin the bar was removed on purpose (no "removed by an update" warning).
$beat = Join-Path $env:USERPROFILE "TokenTracker\bar-running.json"
if (Test-Path $beat) { Remove-Item $beat -Force }
Write-Host "LM Studio restored. Numbers kept in $env:USERPROFILE\TokenTracker" -ForegroundColor Green
