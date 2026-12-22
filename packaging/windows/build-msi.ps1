# Build Jarvis for Windows (PREVIEW: not yet run). Run on Windows with Node 24+ and the WiX Toolset v4+ (`wix`).
#
#   powershell -File packaging\windows\build-msi.ps1 [-Version 0.1.0]
#
# Steps: bundle (esbuild), make the single-executable blob, copy node.exe and inject the blob (postject), then build
# Jarvis-<version>-x64.msi from jarvis.wxs with the PowerShell helper and tray beside the program. Unsigned: a Windows
# code-signing certificate is needed to sign it (SmartScreen warns until then).
param([string]$Version = "0.1.0")
$ErrorActionPreference = 'Stop'
$root = Resolve-Path "$PSScriptRoot\..\.."
$build = Join-Path $root ".build\windows"; New-Item -ItemType Directory -Force -Path $build | Out-Null
$stage = Join-Path $build "Jarvis"; New-Item -ItemType Directory -Force -Path $stage | Out-Null
npx esbuild "$root\src\main.ts" --bundle --platform=node --format=cjs --target=node24 --outfile="$build\jarvis.cjs" --define:process.env.JARVIS_BUILD_VERSION="'$Version'" --log-override:empty-import-meta=silent
@{ main = "$build\jarvis.cjs"; output = "$build\sea.blob"; disableExperimentalSEAWarning = $true } | ConvertTo-Json | Set-Content "$build\sea-config.json"
node --experimental-sea-config "$build\sea-config.json"
Copy-Item (Get-Command node).Source "$stage\jarvis.exe" -Force
npx postject "$stage\jarvis.exe" NODE_SEA_BLOB "$build\sea.blob" --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
Copy-Item "$root\native\windows\helper.ps1" "$stage\helper.ps1" -Force
Copy-Item "$root\tray\windows\tray.ps1" "$stage\tray.ps1" -Force
Copy-Item "$root\assets\fonts" "$stage\resources\fonts" -Recurse -Force
Copy-Item "$root\LICENSE" "$stage\LICENSE.txt" -Force
wix build "$PSScriptRoot\jarvis.wxs" -d Version=$Version -d Stage=$stage -o "$root\dist\Jarvis-$Version-x64.msi"
if ($LASTEXITCODE -ne 0) { throw "wix build failed ($LASTEXITCODE)" }
$hash = (Get-FileHash "$root\dist\Jarvis-$Version-x64.msi" -Algorithm SHA256).Hash.ToLower()
"$hash  Jarvis-$Version-x64.msi" | Add-Content "$root\dist\SHA256SUMS.txt"
Write-Output "Built dist\Jarvis-$Version-x64.msi (unsigned). SHA-256 $hash"
