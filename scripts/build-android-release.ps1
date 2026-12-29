# Build only; never uploads, reads secrets into logs, changes quotas or creates keys.
# Run on the existing authorized signing workstation after git pull --ff-only.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$required = @('JAVA_HOME','ANDROID_HOME','KEYSTORE_PATH','KEYSTORE_PASSWORD','KEY_ALIAS','KEY_PASSWORD')
foreach ($key in $required) { if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($key))) { throw "Variabile locale non configurata: $key" } }
if (-not (Test-Path -LiteralPath $env:KEYSTORE_PATH -PathType Leaf)) { throw 'Keystore di upload non disponibile: usare quello gia autorizzato, non crearne uno nuovo.' }
Push-Location $root
try {
  & node tests/simple-path.test.cjs
  if ($LASTEXITCODE -ne 0) { throw 'Verifiche percorso fallite.' }
  Push-Location (Join-Path $root 'android')
  try {
    & .\gradlew.bat clean testDebugUnitTest bundleRelease
    if ($LASTEXITCODE -ne 0) { throw 'Build Android fallita.' }
    $bundle = Join-Path (Get-Location) 'app\build\outputs\bundle\release\app-release.aab'
    if (-not (Test-Path -LiteralPath $bundle -PathType Leaf)) { throw 'Bundle non trovato.' }
    & (Join-Path $env:JAVA_HOME 'bin\jarsigner.exe') -verify $bundle
    if ($LASTEXITCODE -ne 0) { throw 'Firma AAB non verificata.' }
    Write-Host ('AAB: ' + $bundle)
    Get-FileHash -LiteralPath $bundle -Algorithm SHA256
  } finally { Pop-Location }
} finally { Pop-Location }
