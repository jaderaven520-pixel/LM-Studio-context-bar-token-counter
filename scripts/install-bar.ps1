# LM Studio Token Bar - bar installer (patches LM Studio so the bar shows).
# Run this once, and again after every LM Studio update.
# It is safe to run any number of times.
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-bar.ps1
#   (or double-click "repair-after-update.bat")
#
# Optional: -LMStudioDir "D:\Apps\LM Studio"  if LM Studio is installed somewhere unusual.

param([string]$LMStudioDir = "")

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Say($msg, $color = "Gray") { Write-Host $msg -ForegroundColor $color }

# 1. Find LM Studio's "resources" folder -------------------------------------
$candidates = @()
if ($LMStudioDir) { $candidates += $LMStudioDir }
$running = Get-Process -Name "LM Studio" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($running -and $running.Path) { $candidates += (Split-Path -Parent $running.Path) }
$candidates += "$env:LOCALAPPDATA\Programs\LM Studio"
$candidates += "$env:ProgramFiles\LM Studio"
$candidates += "${env:ProgramFiles(x86)}\LM Studio"

$res = $null
foreach ($c in $candidates) {
    if ($c -and (Test-Path (Join-Path $c "resources"))) {
        $r = Join-Path $c "resources"
        if ((Test-Path "$r\app.asar") -or (Test-Path "$r\app-orig.asar") -or (Test-Path "$r\app\package.json") -or (Test-Path "$r\app-orig\package.json")) { $res = $r; break }
    }
}
if (-not $res) {
    Say "Could not find LM Studio. Run again with -LMStudioDir ""<folder that contains LM Studio.exe>""" Red
    exit 1
}
Say "LM Studio resources folder: $res"

# 2. LM Studio must be closed -------------------------------------------------
$procs = Get-Process -Name "LM Studio" -ErrorAction SilentlyContinue
if ($procs) {
    $answer = Read-Host "LM Studio is running and must be closed. Close it now? (y/n)"
    if ($answer -ne "y") { Say "Cancelled. Close LM Studio and run this again." Yellow; exit 1 }
    $procs | Stop-Process -Force
    Start-Sleep -Seconds 3
}

$asar      = Join-Path $res "app.asar"
$asarUnp   = Join-Path $res "app.asar.unpacked"
$orig      = Join-Path $res "app-orig.asar"
$origUnp   = Join-Path $res "app-orig.asar.unpacked"
$appDir    = Join-Path $res "app"

# 3. Move LM Studio's own app aside --------------------------------------------
# Electron loads resources\app.asar first; if missing, it loads the
# resources\app folder. Older LM Studio ships app.asar; newer versions ship a
# plain resources\app folder. Both layouts are handled.
$origDir = Join-Path $res "app-orig"
$layout = $null
function Test-IsHook($dir) {
    $pj = Join-Path $dir "package.json"
    if (-not (Test-Path $pj)) { return $false }
    try { return ((Get-Content $pj -Raw | ConvertFrom-Json).main -eq "tokbar-main.cjs") } catch { return $false }
}

if (Test-Path $asar) {
    # Packed layout: fresh install, or an update put a new app.asar back.
    if (Test-Path $orig)    { Remove-Item $orig -Force }
    if (Test-Path $origUnp) { Remove-Item $origUnp -Recurse -Force }
    Rename-Item $asar "app-orig.asar"
    if (Test-Path $asarUnp) { Rename-Item $asarUnp "app-orig.asar.unpacked" }
    Say "Moved app.asar -> app-orig.asar"
    $layout = "asar"
} elseif (Test-Path $orig) {
    Say "Already patched (archive layout); refreshing the hook files."
    $layout = "asar"
} elseif ((Test-Path (Join-Path $appDir "package.json")) -or (Test-Path (Join-Path $origDir "package.json"))) {
    # Folder layout (newer LM Studio). LM Studio looks up its own files by the
    # path resources\app\..., so its folder must stay where it is. We patch it in
    # place: only package.json's "main" changes (original saved alongside).
    if ((Test-Path (Join-Path $origDir "package.json")) -and ((-not (Test-Path $appDir)) -or (Test-IsHook $appDir))) {
        # Repair an earlier install that moved the folder to app-orig.
        if (Test-Path $appDir) { Remove-Item $appDir -Recurse -Force }
        Rename-Item $origDir "app"
        Say "Restored app-orig -> app (fixes GPU detection)"
    }
    $layout = "inplace"
} else {
    Say "Could not find LM Studio's app files. Reinstall LM Studio, then run this again." Red
    exit 1
}

# 4. Read LM Studio's package.json ----------------------------------------------
if ($layout -eq "inplace") {
    $savedPkg = Join-Path $appDir "package.tokbar-orig.json"
    if (-not (Test-Path $savedPkg)) {
        # First patch of this LM Studio version: keep LM Studio's own package.json.
        Copy-Item (Join-Path $appDir "package.json") $savedPkg -Force
    } elseif (-not (Test-IsHook $appDir)) {
        # LM Studio updated: its new package.json replaced ours; save the new one.
        Copy-Item (Join-Path $appDir "package.json") $savedPkg -Force
    }
    $pkgText = Get-Content $savedPkg -Raw
} else {
# An .asar file is: 16-byte prefix, a JSON table of contents, then the files.
Add-Type -TypeDefinition @"
using System;
public static class AsarToc {
    // Returns the JSON text of a top-level entry in the asar table of contents.
    public static string TopLevelEntry(string json, string name) {
        int depth = 0, i = 0, n = json.Length;
        while (i < n) {
            char c = json[i];
            if (c == '"') {
                int j = i + 1;
                while (j < n && json[j] != '"') { if (json[j] == '\\') j++; j++; }
                string s = json.Substring(i + 1, j - i - 1);
                if (depth == 2 && s == name) {
                    int k = json.IndexOf('{', j);
                    int d = 0, e = k;
                    for (; e < n; e++) {
                        if (json[e] == '{') d++;
                        else if (json[e] == '}') { d--; if (d == 0) break; }
                    }
                    return json.Substring(k, e - k + 1);
                }
                i = j + 1; continue;
            }
            if (c == '{' || c == '[') depth++;
            else if (c == '}' || c == ']') depth--;
            i++;
        }
        return null;
    }
}
"@ -ErrorAction SilentlyContinue

$fs = [IO.File]::OpenRead($orig)
try {
    $br = New-Object IO.BinaryReader($fs)
    $null       = $br.ReadUInt32()
    $headerSize = $br.ReadUInt32()
    $null       = $br.ReadUInt32()
    $jsonLen    = $br.ReadUInt32()
    $toc = [Text.Encoding]::UTF8.GetString($br.ReadBytes([int]$jsonLen))
    $entry = [AsarToc]::TopLevelEntry($toc, "package.json")
    if (-not $entry) { throw "package.json not found in archive" }
    $size   = [int64]([regex]::Match($entry, '"size"\s*:\s*(\d+)').Groups[1].Value)
    $offset = [int64]([regex]::Match($entry, '"offset"\s*:\s*"(\d+)"').Groups[1].Value)
    $null = $fs.Seek(8 + $headerSize + $offset, [IO.SeekOrigin]::Begin)
    $pkgText = [Text.Encoding]::UTF8.GetString($br.ReadBytes([int]$size))
} finally { $fs.Close() }
}

$pkg = $pkgText | ConvertFrom-Json
$origMain = if ($pkg.main) { $pkg.main } else { "index.js" }
Say "LM Studio $($pkg.version), original start file: $origMain"

# 5. Write the hook (resources\app) ---------------------------------------------
if ($layout -ne "inplace") {
    if (Test-Path $appDir) { Remove-Item $appDir -Recurse -Force }
    New-Item -ItemType Directory -Path $appDir | Out-Null
}
$pkg.main = "tokbar-main.cjs"
$pkg | Add-Member -NotePropertyName "tokbarOriginalMain" -NotePropertyValue $origMain -Force
$utf8 = New-Object Text.UTF8Encoding($false)   # no BOM
[IO.File]::WriteAllText((Join-Path $appDir "package.json"), ($pkg | ConvertTo-Json -Depth 50), $utf8)
Copy-Item (Join-Path (Split-Path -Parent $here) "patch\tokbar-main.cjs") (Join-Path $appDir "tokbar-main.cjs") -Force

# 6. Numbers folder, outside LM Studio ------------------------------------------
$dataDir = Join-Path $env:USERPROFILE "TokenTracker"
New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
$dataFile = Join-Path $dataDir "tokens.json"
if (-not (Test-Path $dataFile)) {
    [IO.File]::WriteAllText($dataFile, '{ "version": 1, "lifetime": 0, "chats": {} }', $utf8)
}

Say ""
Say "Done. Start LM Studio - the token bar appears at the top of the window." Green
Say "Your numbers are kept in $dataFile"
Say "If LM Studio will not start, double-click uninstall.bat to undo everything." Yellow
