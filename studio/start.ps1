param([switch]$WithJupyter)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (!(Test-Path node_modules)) { npm.cmd ci; if ($LASTEXITCODE) {throw 'npm ci failed'} }
if ($WithJupyter -or !(Test-Path dist/compatible/src) -or !(Test-Path "$env:LOCALAPPDATA\Programs\agentcode\host\node.exe")) { & .\setup-host.ps1 -WithJupyter:$WithJupyter }
if (!(Test-NetConnection -ComputerName 127.0.0.1 -Port 4176 -InformationLevel Quiet -WarningAction SilentlyContinue)) {
    $service=Start-Process -WindowStyle Hidden -FilePath (Get-Command node.exe).Source -ArgumentList 'extension-host.mjs' -WorkingDirectory $PSScriptRoot -RedirectStandardOutput ext.log -RedirectStandardError ext-errors.log -PassThru
    $service.Id | Set-Content ext.pid
}
if (!(Test-Path dist/out/app.js)) { node build.mjs; if ($LASTEXITCODE) {throw 'build failed'} }
foreach ($target in @('chat','studio')) {
    $existing = $null
    if (Test-Path "$target.pid") { $existing = Get-Process -Id (Get-Content "$target.pid") -ErrorAction SilentlyContinue }
    if ($existing -and $existing.ProcessName -eq 'node') { continue }
    if ($target -eq 'chat') {
        $chat=Start-Process -WindowStyle Hidden -FilePath (Get-Command node.exe).Source -ArgumentList 'chat.mjs' -WorkingDirectory $PSScriptRoot -RedirectStandardOutput chat.log -RedirectStandardError chat-errors.log -PassThru
        $chat.Id | Set-Content chat.pid
        continue
    }
$proc=Start-Process -WindowStyle Hidden -FilePath (Get-Command node.exe).Source -ArgumentList 'server.mjs' -WorkingDirectory $PSScriptRoot -RedirectStandardOutput studio.log -RedirectStandardError errors.log -PassThru
$proc.Id | Set-Content studio.pid
}
Write-Output 'http://127.0.0.1:4173'

