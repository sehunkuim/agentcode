$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$app=Join-Path $env:LOCALAPPDATA 'Programs\agentcode'
if (!(Test-Path "$app\agentcode.exe")) {throw 'Run windows\install.ps1 in a clean profile first.'}
if (!(Test-Path dist\reh.tar.gz)) {
    curl.exe -fL --retry 3 "https://github.com/VSCodium/vscodium/releases/download/1.143.17232/vscodium-reh-web-win32-x64-1.143.17232.tar.gz" -o dist\reh.tar.gz
    if ($LASTEXITCODE) {throw 'VSCodium download failed'}
}
if ((Get-FileHash dist\reh.tar.gz).Hash -ne '391348e8fcecce9a6a14907d9663d5d0a67726abb2a001a71aaabe2616613489') {throw 'VSCodium archive mismatch'}
python.exe windows\share.py
if ($LASTEXITCODE) {throw 'Packaging failed'}
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /out:dist\win\agentcode-Setup-x64.exe "/win32icon:$app\agentcode.ico" /resource:dist\win\share.zip,payload /reference:System.Drawing.dll /reference:System.Windows.Forms.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll windows\share-setup.cs
if ($LASTEXITCODE) {throw 'Setup compilation failed'}
$hash=(Get-FileHash dist\win\agentcode-Setup-x64.exe).Hash.ToLowerInvariant()
"$hash  agentcode-Setup-x64.exe" | Set-Content -Encoding ascii dist\win\SHA256SUMS.txt
Write-Output "dist\win\agentcode-Setup-x64.exe  $hash"
