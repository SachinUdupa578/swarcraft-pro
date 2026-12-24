$ErrorActionPreference = 'Stop'

# Run from the root of the extracted swarcraft-pro folder.
$root = (Get-Location).Path
$backend = Join-Path $root 'backend'
$requirementsPath = Join-Path $backend 'requirements.txt'
$constraintsPath = Join-Path $backend 'constraints.txt'
$dockerfilePath = Join-Path $backend 'Dockerfile'

foreach ($path in @($requirementsPath, $constraintsPath, $dockerfilePath)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "Required file not found: $path`nRun this script from the swarcraft-pro project root."
    }
}

$dockerfile = [System.IO.File]::ReadAllText($dockerfilePath)
if ($dockerfile -notmatch '(?m)^\s*build-essential\s*\\?\s*$') {
    throw 'The previous compiler fix is missing: backend/Dockerfile must install build-essential. Restore that line before rebuilding.'
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item -LiteralPath $requirementsPath -Destination "$requirementsPath.bak-$stamp"
Copy-Item -LiteralPath $constraintsPath -Destination "$constraintsPath.bak-$stamp"
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

# audio-separator 0.49.1 and ml-dtypes 0.7.0 both require NumPy >=2.
# NumPy 2.4.6 is supported by Python 3.11 and SciPy 1.16's <2.6 range.
$requirements = [System.IO.File]::ReadAllText($requirementsPath)
foreach ($check in @(
    @{ Name = 'numpy'; Version = '2.4.6' },
    @{ Name = 'typing_extensions'; Version = '4.16.0' }
)) {
    $pattern = '(?m)^' + [regex]::Escape($check.Name) + '==[^\r\n]+$'
    if ($requirements -notmatch $pattern) {
        throw "Missing $($check.Name)==... pin in backend/requirements.txt. Backups have been created; no build was started."
    }
    $requirements = [regex]::Replace($requirements, $pattern, "$($check.Name)==$($check.Version)")
}
[System.IO.File]::WriteAllText($requirementsPath, $requirements, $utf8NoBom)

# Apply the same pins during the separate audio-separator install, preventing
# pip from choosing a different NumPy / typing / resampy set in the first pass.
$constraints = [System.IO.File]::ReadAllText($constraintsPath)
foreach ($pin in @('numpy==2.4.6', 'typing_extensions==4.16.0', 'resampy==0.4.2')) {
    $name = ($pin -split '==')[0]
    $pattern = '(?mi)^' + [regex]::Escape($name) + '==[^\r\n]+$'
    if ($constraints -match $pattern) {
        $constraints = [regex]::Replace($constraints, $pattern, $pin)
    } else {
        $constraints = $constraints.TrimEnd() + "`r`n$pin"
    }
}
$constraints = $constraints.TrimEnd() + "`r`n"
[System.IO.File]::WriteAllText($constraintsPath, $constraints, $utf8NoBom)

Write-Host ''
Write-Host 'Dependency configuration updated successfully.' -ForegroundColor Green
Write-Host '  requirements.txt: numpy==2.4.6 and typing_extensions==4.16.0'
Write-Host '  constraints.txt:  numpy==2.4.6, typing_extensions==4.16.0, resampy==0.4.2'
Write-Host '  Dockerfile:       build-essential is present'
Write-Host "  Backups:          requirements.txt.bak-$stamp and constraints.txt.bak-$stamp"
Write-Host ''
Write-Host 'Next commands:' -ForegroundColor Cyan
Write-Host '  docker compose config --quiet'
Write-Host '  docker compose build --progress=plain backend worker'
Write-Host '  docker compose up -d   # only after the build command succeeds'
