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
$StartMarker = '/* SWARCRAFT BLACK STUDIO UI — v1'
$EndMarker = '/* END SWARCRAFT BLACK STUDIO UI — v1 */'

if (-not (Test-Path -LiteralPath $ComposePath -PathType Leaf)) {
    throw "Project root not recognised: docker-compose.yml was not found in $Root"
}
foreach ($path in @($CssPath, $LayoutPath, $PatchPath)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "Required file not found: $path. No project files were changed."
    }
}

$CurrentCss = [System.IO.File]::ReadAllText($CssPath)
$CurrentLayout = [System.IO.File]::ReadAllText($LayoutPath)
$PatchCss = [System.IO.File]::ReadAllText($PatchPath).Trim().Replace("`r`n", "`n").Replace("`r", "`n")
$CurrentCss = $CurrentCss.Replace("`r`n", "`n").Replace("`r", "`n")

if (-not $CurrentCss.Contains('.sw-shell') -or -not $CurrentCss.Contains('.sw-inspector')) {
    throw 'Expected SwarCraft studio selectors were not found. No project files were changed.'
}
if (-not $CurrentLayout.Contains('themeColor')) {
    throw 'The expected viewport themeColor setting was not found. No project files were changed.'
}

# Idempotent update: replace only this installer's own block on repeat runs.
$Block = $PatchCss + "`n" + $EndMarker
if ($CurrentCss.Contains($StartMarker)) {
    $Pattern = '(?s)' + [regex]::Escape($StartMarker) + '.*?' + [regex]::Escape($EndMarker)
    if (-not [regex]::IsMatch($CurrentCss, $Pattern)) {
        throw 'The existing black-studio UI block is incomplete. No project files were changed.'
    }
    $Regex = [regex]::new($Pattern, [System.Text.RegularExpressions.RegexOptions]::Singleline)
    $UpdatedCss = $Regex.Replace($CurrentCss, [System.Text.RegularExpressions.MatchEvaluator]{ param($m) $Block }, 1)
} else {
    $UpdatedCss = $CurrentCss.TrimEnd() + "`n`n" + $Block + "`n"
}

$UpdatedLayout = [regex]::Replace(
    $CurrentLayout,
    'themeColor\s*:\s*["''][^"'']*["'']',
    'themeColor: "#000000"',
    1
)
if ($UpdatedLayout -eq $CurrentLayout -and $CurrentLayout -notmatch 'themeColor\s*:\s*["'']#000000["'']') {
    throw 'Could not update the browser theme color safely. No project files were changed.'
}
if (-not $UpdatedCss.Contains($StartMarker) -or -not $UpdatedCss.Contains($EndMarker)) {
    throw 'CSS block validation failed before backup. No project files were changed.'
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
        throw 'Post-write CSS validation failed.'
    }
    if ($CheckLayout -notmatch 'themeColor\s*:\s*["'']#000000["'']') {
        throw 'Post-write browser theme color validation failed.'
    }
} catch {
    Copy-Item -LiteralPath $BackupCss -Destination $CssPath -Force
    Copy-Item -LiteralPath $BackupLayout -Destination $LayoutPath -Force
    throw "Black-studio UI update failed; original files were restored. Details: $($_.Exception.Message)"
}

Write-Host ''
Write-Host 'SwarCraft Pro black studio UI update applied.' -ForegroundColor Green
Write-Host "Backup: $BackupRoot"
Write-Host 'Updated files:'
Write-Host '  frontend\src\app\globals.css'
Write-Host '  frontend\src\app\layout.tsx'
Write-Host 'Visual corrections:'
Write-Host '  Pure black application canvas; ambient blue/purple background haze removed.'
Write-Host '  Matte-black panels with restrained neutral dividers.'
Write-Host '  1px slow colour-shifting edges only around framed surfaces; no button or clip glow.'
Write-Host '  Inspector slot card and action buttons constrained to the panel width.'
Write-Host '  Paint containment removed from main panels to prevent clipped child controls.'
Write-Host 'No backend, audio, vocal, instrument, percussion, database, or project data files changed.'
Write-Host 'Next: refresh the running frontend (Ctrl+Shift+R); no backend rebuild is required.'
