param(
    [Parameter(Mandatory = $true)]
    [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$patchRoot = Join-Path $scriptRoot 'patch'
$projectPath = (Resolve-Path -LiteralPath $ProjectRoot).Path

$workspaceRelative = 'frontend\src\components\studio-workspace.tsx'
$cssRelative = 'frontend\src\app\globals.css'
$layoutRelative = 'frontend\src\app\layout.tsx'
$brandRelative = 'frontend\src\components\swarcraft-brand.tsx'
$audioRelative = 'frontend\public\swarcraft-sonic-logo.wav'
$faviconRelative = 'frontend\public\favicon.svg'

$workspacePath = Join-Path $projectPath $workspaceRelative
$cssPath = Join-Path $projectPath $cssRelative
$layoutPath = Join-Path $projectPath $layoutRelative
$brandPath = Join-Path $projectPath $brandRelative
$audioPath = Join-Path $projectPath $audioRelative
$faviconPath = Join-Path $projectPath $faviconRelative

$brandSource = Join-Path $patchRoot $brandRelative
$audioSource = Join-Path $patchRoot $audioRelative
$faviconSource = Join-Path $patchRoot $faviconRelative
$baseCssSource = Join-Path $patchRoot 'intro-base.css'
$v2CssSource = Join-Path $patchRoot 'sonic-intro-v2.css'

foreach ($required in @($workspacePath, $cssPath, $layoutPath, $brandSource, $audioSource, $faviconSource, $baseCssSource, $v2CssSource)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "Required file not found: $required. No project files were changed."
    }
}

$workspaceText = [System.IO.File]::ReadAllText($workspacePath)
$cssText = [System.IO.File]::ReadAllText($cssPath)
$layoutText = [System.IO.File]::ReadAllText($layoutPath)
$brandTemplate = [System.IO.File]::ReadAllText($brandSource)
$baseIntroCss = [System.IO.File]::ReadAllText($baseCssSource)
$v2Css = [System.IO.File]::ReadAllText($v2CssSource)

# Verify the target application before creating backups.
if (-not $workspaceText.Contains('const [booting, setBooting] = useState(true);') -and
    -not $workspaceText.Contains('SwarCraftIntro')) {
    throw 'The studio workspace does not match the expected SwarCraft component. No project files were changed.'
}
if (-not $cssText.Contains('.sw-shell') -or -not $layoutText.Contains('SwarCraft Pro')) {
    throw 'The frontend stylesheet/layout does not match SwarCraft Pro. No project files were changed.'
}

# Validate the selected recording and its fixed checksum.
$audioBytes = [System.IO.File]::ReadAllBytes($audioSource)
if ($audioBytes.Length -lt 44 -or
    [System.Text.Encoding]::ASCII.GetString($audioBytes, 0, 4) -ne 'RIFF' -or
    [System.Text.Encoding]::ASCII.GetString($audioBytes, 8, 4) -ne 'WAVE') {
    throw 'The selected recording is not a valid WAV file. No project files were changed.'
}
$sha = [System.Security.Cryptography.SHA256]::Create()
try {
    $hashBytes = $sha.ComputeHash($audioBytes)
    $actualHash = ([System.BitConverter]::ToString($hashBytes)).Replace('-', '').ToUpperInvariant()
}
finally { $sha.Dispose() }
$expectedHash = '6F465BCC47ABF5A8E1853E168473F20FBEA47773AA3FB0EAE441C7FAE45854ED'
if ($actualHash -ne $expectedHash) {
    throw "Recording checksum mismatch. Expected $expectedHash; received $actualHash. No project files were changed."
}

# Prepare workspace integration only if it is not already present.
$hasIntroImport = $workspaceText.Contains('import { SwarCraftIntro, SwarCraftMark } from "@/components/swarcraft-brand";')
$hasIntroComponent = $workspaceText.Contains('<SwarCraftIntro')
$hasIntroState = $workspaceText.Contains('showSonicIntro')
$hasIntroRef = $workspaceText.Contains('sonicIntroCheckedRef')
$hasBrandMark = $workspaceText.Contains('sw-brand-mark-svg')
$integrationFlags = @($hasIntroImport, $hasIntroComponent, $hasIntroState, $hasIntroRef, $hasBrandMark)
$alreadyIntegrated = $true
foreach ($flag in $integrationFlags) { if (-not $flag) { $alreadyIntegrated = $false } }
$partiallyIntegrated = $false
$someIntegrated = $false
foreach ($flag in $integrationFlags) { if ($flag) { $someIntegrated = $true } }
if ($someIntegrated -and -not $alreadyIntegrated) {
    throw 'A partial Sonic Intro integration was found in studio-workspace.tsx. No project files were changed; restore that file from its latest SwarCraft backup before retrying.'
}

$updatedWorkspace = $workspaceText
if (-not $alreadyIntegrated) {
    $importAnchor = 'import { MasterSpectrum } from "@/components/master-spectrum";'
    if ($updatedWorkspace.Contains($importAnchor) -eq $false) { throw 'Could not locate the MasterSpectrum import anchor. No project files were changed.' }
    $updatedWorkspace = $updatedWorkspace.Replace($importAnchor, $importAnchor + "`r`nimport { SwarCraftIntro, SwarCraftMark } from `"@/components/swarcraft-brand`";")

    $stateAnchor = '  const [booting, setBooting] = useState(true);'
    if (-not $updatedWorkspace.Contains($stateAnchor)) { throw 'Could not locate the studio boot state. No project files were changed.' }
    $stateAdd = @'
  const [showSonicIntro, setShowSonicIntro] = useState(false);
  const [sonicIntroKey, setSonicIntroKey] = useState(0);
'@
    $updatedWorkspace = $updatedWorkspace.Replace($stateAnchor, $stateAnchor + "`r`n" + $stateAdd.TrimEnd())

    $refAnchor = '  const suppressSaveRef = useRef(false);'
    if (-not $updatedWorkspace.Contains($refAnchor)) { throw 'Could not locate the studio save reference anchor. No project files were changed.' }
    $refAdd = @'
  const sonicIntroCheckedRef = useRef(false);

  const closeSonicIntro = useCallback(() => setShowSonicIntro(false), []);
  const replaySonicIntro = useCallback(() => {
    setSonicIntroKey((value) => value + 1);
    setShowSonicIntro(true);
  }, []);
'@
    $updatedWorkspace = $updatedWorkspace.Replace($refAnchor, $refAnchor + "`r`n" + $refAdd.TrimEnd())

    $effectAnchor = '  }, [engine, notify]);'
    if (-not $updatedWorkspace.Contains($effectAnchor)) { throw 'Could not locate the studio boot effect anchor. No project files were changed.' }
    $effectAdd = @'

  // Show the SwarCraft sonic identity once per browser tab after the studio loads.
  useEffect(() => {
    if (booting || !project || sonicIntroCheckedRef.current) return;
    sonicIntroCheckedRef.current = true;
    let alreadySeen = false;
    try {
      alreadySeen = window.sessionStorage.getItem("swarcraft-sonic-intro-v2-seen") === "1";
      if (!alreadySeen) window.sessionStorage.setItem("swarcraft-sonic-intro-v2-seen", "1");
    } catch {
      // Storage may be disabled; the in-memory ref prevents repeat playback.
    }
    if (!alreadySeen) setShowSonicIntro(true);
  }, [booting, project]);
'@
    $updatedWorkspace = $updatedWorkspace.Replace($effectAnchor, $effectAnchor + $effectAdd)

    $oldBrand = '<div className="sw-brand"><span className="sw-brand-mark">S</span><div><strong>SWARCRAFT</strong><small>COVER STUDIO</small></div></div>'
    if (-not $updatedWorkspace.Contains($oldBrand)) { throw 'Could not locate the original plain-S header mark. No project files were changed.' }
    $newBrand = @'
<button type="button" className="sw-brand" onClick={replaySonicIntro} aria-label="Replay SwarCraft opening animation" title="Replay SwarCraft intro">
          <span className="sw-brand-mark"><SwarCraftMark className="sw-brand-mark-svg" /></span>
          <span className="sw-brand-copy"><strong>SWARCRAFT</strong><small>COVER STUDIO</small></span>
        </button>
'@
    $newBrand = $newBrand.TrimEnd()
    $updatedWorkspace = $updatedWorkspace.Replace($oldBrand, $newBrand)

    $lastMainClose = $updatedWorkspace.LastIndexOf('</main>')
    if ($lastMainClose -lt 0) { throw 'Could not locate the studio root element. No project files were changed.' }
    $introMount = "      {showSonicIntro && <SwarCraftIntro key={sonicIntroKey} onComplete={closeSonicIntro} />}`r`n      "
    $updatedWorkspace = $updatedWorkspace.Insert($lastMainClose, $introMount)
}
else {
    $updatedWorkspace = $updatedWorkspace.Replace('swarcraft-sonic-intro-seen', 'swarcraft-sonic-intro-v2-seen')
}

# Append the introductory styles without replacing the user's current black-studio stylesheet.
$updatedCss = $cssText
if (-not $updatedCss.Contains('.sw-sonic-intro')) {
    $updatedCss = $updatedCss.TrimEnd() + "`r`n`r`n" + $baseIntroCss.Trim() + "`r`n"
}
$startMarker = '/* SWARCRAFT SONIC INTRO V2 START */'
$endMarker = '/* SWARCRAFT SONIC INTRO V2 END */'
$hasStart = $updatedCss.Contains($startMarker)
$hasEnd = $updatedCss.Contains($endMarker)
if ($hasStart -xor $hasEnd) { throw 'A partial v2 intro CSS block was found. No project files were changed.' }
if ($hasStart -and $hasEnd) {
    $pattern = '(?s)\s*/\* SWARCRAFT SONIC INTRO V2 START \*/.*?/\* SWARCRAFT SONIC INTRO V2 END \*/'
    $updatedCss = [System.Text.RegularExpressions.Regex]::Replace($updatedCss, $pattern, '')
}
$updatedCss = $updatedCss.TrimEnd() + "`r`n`r`n" + $v2Css.Trim() + "`r`n"

# Preserve existing metadata and add the custom favicon reference only when absent.
$updatedLayout = $layoutText
if ($updatedLayout -notmatch 'icons\s*:') {
    $layoutAnchor = '  applicationName: "SwarCraft Pro",'
    if (-not $updatedLayout.Contains($layoutAnchor)) { throw 'Could not locate application metadata anchor. No project files were changed.' }
    $updatedLayout = $updatedLayout.Replace($layoutAnchor, $layoutAnchor + "`r`n  icons: { icon: `"/favicon.svg`" },")
}

# Confirm all generated source content is ready before creating backups.
if (-not $updatedWorkspace.Contains('SwarCraftIntro') -or
    -not $updatedWorkspace.Contains('sw-brand-mark-svg') -or
    -not $brandTemplate.Contains('CLICK TO ENTER') -or
    -not $brandTemplate.Contains('INTRO_DURATION_MS = 10_200') -or
    -not $brandTemplate.Contains('/swarcraft-sonic-logo.wav?source=recording-b-20261224') -or
    -not $updatedCss.Contains($startMarker) -or
    -not $updatedCss.Contains($endMarker)) {
    throw 'Pre-install content validation failed. No project files were changed.'
}

$targets = @($workspaceRelative, $cssRelative, $layoutRelative, $brandRelative, $audioRelative, $faviconRelative)
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $projectPath ('.swarcraft-recorded-intro-complete-backup-' + $stamp)
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
$backedUp = New-Object System.Collections.Generic.List[string]
$created = New-Object System.Collections.Generic.List[string]
$written = New-Object System.Collections.Generic.List[string]
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

try {
    foreach ($relative in $targets) {
        $destination = Join-Path $projectPath $relative
        if (Test-Path -LiteralPath $destination -PathType Leaf) {
            $backupPath = Join-Path $backupRoot $relative
            $backupDirectory = Split-Path -Parent $backupPath
            New-Item -ItemType Directory -Path $backupDirectory -Force | Out-Null
            Copy-Item -LiteralPath $destination -Destination $backupPath -Force
            $backedUp.Add($relative)
        } else {
            $created.Add($relative)
        }
    }

    # Create parent folders only for files that are being added.
    foreach ($relative in $targets) {
        $destination = Join-Path $projectPath $relative
        $directory = Split-Path -Parent $destination
        if (-not (Test-Path -LiteralPath $directory -PathType Container)) {
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
    }

    [System.IO.File]::WriteAllText($workspacePath, $updatedWorkspace, $utf8NoBom); $written.Add($workspaceRelative)
    [System.IO.File]::WriteAllText($cssPath, $updatedCss, $utf8NoBom); $written.Add($cssRelative)
    [System.IO.File]::WriteAllText($layoutPath, $updatedLayout, $utf8NoBom); $written.Add($layoutRelative)

    $brandForInstall = $brandTemplate
    Copy-Item -LiteralPath $faviconSource -Destination $faviconPath -Force; $written.Add($faviconRelative)
    Copy-Item -LiteralPath $audioSource -Destination $audioPath -Force; $written.Add($audioRelative)
    [System.IO.File]::WriteAllText($brandPath, $brandForInstall, $utf8NoBom); $written.Add($brandRelative)

    $installedBrand = [System.IO.File]::ReadAllText($brandPath)
    $installedWorkspace = [System.IO.File]::ReadAllText($workspacePath)
    $installedCss = [System.IO.File]::ReadAllText($cssPath)
    $installedAudio = [System.IO.File]::ReadAllBytes($audioPath)
    $check = [System.Security.Cryptography.SHA256]::Create()
    try {
        $installedHashBytes = $check.ComputeHash($installedAudio)
        $installedHash = ([System.BitConverter]::ToString($installedHashBytes)).Replace('-', '').ToUpperInvariant()
    }
    finally { $check.Dispose() }

    if (-not $installedBrand.Contains('CLICK TO ENTER') -or
        -not $installedBrand.Contains('INTRO_DURATION_MS = 10_200') -or
        -not $installedBrand.Contains('?source=recording-b-20261224') -or
        -not $installedWorkspace.Contains('<SwarCraftIntro') -or
        -not $installedCss.Contains($startMarker) -or
        -not $installedCss.Contains($endMarker) -or
        $installedHash -ne $expectedHash) {
        throw 'Post-install validation failed.'
    }

    Write-Host ''
    Write-Host 'SwarCraft sonic intro installed with your selected Bansuri + Tabla recording.' -ForegroundColor Green
    Write-Host "Backup: $backupRoot"
    Write-Host 'Selected recording: Candidate B (used directly, no added instruments or notes).'
    Write-Host 'Duration: 10.2 seconds | 48 kHz | stereo | 24-bit PCM'
    Write-Host "SHA-256: $installedHash"
    Write-Host 'Updated files:'
    foreach ($relative in $targets) { Write-Host "  $relative" }
    Write-Host 'The installer added the Sonic Intro integration if it was missing, and preserved the existing stylesheet instead of replacing it.'
    Write-Host 'No backend, worker, database, project audio, or vocal-processing file was changed.'
    Write-Host 'Next: hard-refresh http://localhost:3000 with Ctrl+Shift+R. No Docker image rebuild is required for the development compose setup.'
}
catch {
    Write-Warning 'Installation failed. Rolling back changed files.'
    foreach ($relative in $written) {
        $destination = Join-Path $projectPath $relative
        if ($backedUp.Contains($relative)) {
            $backupPath = Join-Path $backupRoot $relative
            if (Test-Path -LiteralPath $backupPath -PathType Leaf) { Copy-Item -LiteralPath $backupPath -Destination $destination -Force }
        } elseif ($created.Contains($relative) -and (Test-Path -LiteralPath $destination -PathType Leaf)) {
            Remove-Item -LiteralPath $destination -Force
        }
    }
    throw "Install rolled back. Original files restored where applicable. Details: $($_.Exception.Message)"
}
