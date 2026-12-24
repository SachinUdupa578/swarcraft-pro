param(
    [Parameter(Mandatory=$false)]
    [string]$ProjectRoot = (Get-Location).Path
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path -LiteralPath $ProjectRoot).Path
$ComposePath = Join-Path $Root 'docker-compose.yml'
$CssPath = Join-Path $Root 'frontend\src\app\globals.css'
$LayoutPath = Join-Path $Root 'frontend\src\app\layout.tsx'
$PatchPath = Join-Path $PSScriptRoot 'patch\black-studio-ui.css'
$LegacyV1Path = Join-Path $PSScriptRoot 'migration\box-glow-v1.css'
$LegacyV2Path = Join-Path $PSScriptRoot 'migration\box-glow-v2.css'

# ASCII-only markers are intentional: Windows PowerShell 5.1 can decode UTF-8
# scripts without a BOM using the active ANSI code page.
$StartMarker = '/* SWARCRAFT BLACK STUDIO UI v2 BEGIN'
$EndMarker = '/* SWARCRAFT BLACK STUDIO UI v2 END */'
$LegacyV1Marker = 'SWARCRAFT-UNIVERSAL-NEON-BOX-EDGES v1'
$LegacyV2Marker = 'SWARCRAFT-SUBTLE-BOX-EDGES v2'

function Normalize-Text([string]$Text) {
    return $Text.Replace("`r`n", "`n").Replace("`r", "`n")
}

function Remove-ExactLegacyBlock([string]$Text, [string]$Path, [string]$Marker) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Required migration reference is missing: $Path"
    }
    $Count = ([regex]::Matches($Text, [regex]::Escape($Marker))).Count
    if ($Count -gt 1) {
        throw "Found $Count copies of legacy marker '$Marker'. No project files were changed."
    }
    if ($Count -eq 0) { return $Text }

    $Legacy = (Normalize-Text ([System.IO.File]::ReadAllText($Path))).Trim()
    if (-not $Text.Contains($Legacy)) {
        throw "Legacy glow marker '$Marker' was found, but its CSS does not exactly match the packaged version. No project files were changed."
    }
    return $Text.Replace($Legacy, '').TrimEnd()
}

if (-not (Test-Path -LiteralPath $ComposePath -PathType Leaf)) {
    throw "Project root not recognised: docker-compose.yml was not found in $Root"
}
foreach ($Path in @($CssPath, $LayoutPath, $PatchPath, $LegacyV1Path, $LegacyV2Path)) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Required file not found: $Path. No project files were changed."
    }
}

$CurrentCss = Normalize-Text ([System.IO.File]::ReadAllText($CssPath))
$CurrentLayout = [System.IO.File]::ReadAllText($LayoutPath)
$PatchCss = (Normalize-Text ([System.IO.File]::ReadAllText($PatchPath))).Trim()

if (-not $CurrentCss.Contains('.sw-shell') -or -not $CurrentCss.Contains('.sw-inspector')) {
    throw 'Expected SwarCraft studio selectors were not found in globals.css. No project files were changed.'
}
if ($CurrentLayout -notmatch 'themeColor\s*:\s*["''][^"'']+["'']') {
    throw 'The viewport themeColor setting was not found in layout.tsx. No project files were changed.'
}
if (-not $PatchCss.StartsWith($StartMarker)) {
    throw 'The packaged CSS does not start with the expected ASCII marker. No project files were changed.'
}

# Remove earlier v1/v2 box-edge blocks only when they match the exact packaged
# CSS. This avoids leaving a duplicate animated edge after the black-theme pass.
$UpdatedCss = Remove-ExactLegacyBlock $CurrentCss $LegacyV1Path $LegacyV1Marker
$UpdatedCss = Remove-ExactLegacyBlock $UpdatedCss $LegacyV2Path $LegacyV2Marker

# Replace this installer's prior block on repeat runs; otherwise append it once.
$StartIndex = $UpdatedCss.IndexOf($StartMarker, [System.StringComparison]::Ordinal)
if ($StartIndex -ge 0) {
    $EndIndex = $UpdatedCss.IndexOf($EndMarker, $StartIndex, [System.StringComparison]::Ordinal)
    if ($EndIndex -lt 0) {
        throw 'An incomplete previous black-studio block was found. No project files were changed.'
    }
    $AfterEnd = $EndIndex + $EndMarker.Length
    $UpdatedCss = $UpdatedCss.Substring(0, $StartIndex) + $UpdatedCss.Substring($AfterEnd)
}

$Block = $PatchCss + "`n" + $EndMarker
$UpdatedCss = $UpdatedCss.TrimEnd() + "`n`n" + $Block + "`n"

$UpdatedLayout = [regex]::Replace(
    $CurrentLayout,
    'themeColor\s*:\s*["''][^"'']*["'']',
    'themeColor: "#000000"',
    1
)

if (-not $UpdatedCss.Contains($StartMarker) -or -not $UpdatedCss.Contains($EndMarker)) {
    throw 'CSS block validation failed before backup. No project files were changed.'
}
if ($UpdatedLayout -notmatch 'themeColor\s*:\s*["'']#000000["'']') {
    throw 'Browser theme colour validation failed before backup. No project files were changed.'
}

$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupRoot = Join-Path $Root ".swarcraft-black-studio-ui-backup-$Stamp"
$BackupCss = Join-Path $BackupRoot 'frontend\src\app\globals.css'
$BackupLayout = Join-Path $BackupRoot 'frontend\src\app\layout.tsx'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $BackupCss) | Out-Null
Copy-Item -LiteralPath $CssPath -Destination $BackupCss -Force
Copy-Item -LiteralPath $LayoutPath -Destination $BackupLayout -Force

$Utf8NoBom = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false
try {
    [System.IO.File]::WriteAllText($CssPath, $UpdatedCss, $Utf8NoBom)
    [System.IO.File]::WriteAllText($LayoutPath, $UpdatedLayout, $Utf8NoBom)

    $CheckCss = [System.IO.File]::ReadAllText($CssPath)
    $CheckLayout = [System.IO.File]::ReadAllText($LayoutPath)
    if (-not $CheckCss.Contains($StartMarker) -or -not $CheckCss.Contains($EndMarker)) {
        throw 'Post-write CSS marker validation failed.'
    }
    if ($CheckLayout -notmatch 'themeColor\s*:\s*["'']#000000["'']') {
        throw 'Post-write browser theme colour validation failed.'
    }
} catch {
    Copy-Item -LiteralPath $BackupCss -Destination $CssPath -Force
    Copy-Item -LiteralPath $BackupLayout -Destination $LayoutPath -Force
    throw "Black-studio UI update failed; original files were restored. Details: $($_.Exception.Message)"
}

Write-Host ''
Write-Host 'SwarCraft Pro black studio UI v2 applied.' -ForegroundColor Green
Write-Host "Backup: $BackupRoot"
Write-Host 'Updated files:'
Write-Host '  frontend\src\app\globals.css'
Write-Host '  frontend\src\app\layout.tsx'
Write-Host 'Removed any exact previous universal/subtle box-glow block when present.'
Write-Host 'True black canvas; matte panels; 1px low-opacity 36-second edge cycle.'
Write-Host 'Inspector contents constrained to the panel; nested buttons and sliders cannot exceed panel width.'
Write-Host 'No backend, audio, vocal, instrument, percussion, database, or project data files changed.'
Write-Host 'Next: refresh the running frontend with Ctrl+Shift+R; no Docker rebuild is required.'
