param([switch]$WithJupyter)

$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$nodeDirectory=Split-Path (Get-Command node.exe -ErrorAction Stop).Source -Parent
if (!(Test-Path (Join-Path $nodeDirectory 'LICENSE'))) {
    throw 'Use the official Node.js Windows x64 ZIP on PATH. Packaging requires the LICENSE file next to node.exe.'
}
if (!(Test-Path node_modules)) {
    npm.cmd ci
    if ($LASTEXITCODE) {throw 'npm ci failed'}
}
$dest=Join-Path $env:LOCALAPPDATA 'Programs\agentcode'
$exe=Join-Path $dest 'agentcode.exe'
$build=Join-Path $PWD.Path 'dist\win'
$sdk=Join-Path $build 'sdk'
$archive=Join-Path $build 'webview.zip'
$version='1.0.4402.50'
$hash='CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'
New-Item -ItemType Directory -Force -Path $build,$dest | Out-Null
if(!(Test-Path $archive)){
    Invoke-WebRequest -UseBasicParsing -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $archive
}
if((Get-FileHash $archive).Hash -ne $hash){throw 'WebView2 package integrity check failed'}
if(!(Test-Path "$sdk\lib\net462\Microsoft.Web.WebView2.WinForms.dll")){
    Expand-Archive -LiteralPath $archive -DestinationPath $sdk -Force
}
& .\setup-host.ps1 -WithJupyter:$WithJupyter
node.exe build.mjs
if ($LASTEXITCODE) {throw 'Workbench build failed'}
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /optimize+ /reference:System.Windows.Forms.dll /out:dist\win\ssh-prompt.exe windows\ssh-prompt.cs
if($LASTEXITCODE){throw 'SSH prompt compilation failed'}
node.exe windows\pack.mjs
if($LASTEXITCODE){throw 'Packaging failed'}
& "$PSScriptRoot\icon.ps1" "$dest\agentcode.ico"
$core='Microsoft.Web.WebView2.Core.dll'
$forms='Microsoft.Web.WebView2.WinForms.dll'
foreach($file in "$sdk\lib\net462\$core","$sdk\lib\net462\$forms","$sdk\runtimes\win-x64\native\WebView2Loader.dll"){
    Copy-Item -LiteralPath $file -Destination $dest -Force
}
foreach($file in 'LICENSE.txt','NOTICE.txt'){
    Copy-Item -LiteralPath "$sdk\$file" -Destination "$dest\licenses\WebView2-$file" -Force
}
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/out:$exe" "/win32icon:$dest\agentcode.ico" "/reference:$dest\$core" "/reference:$dest\$forms" /reference:System.Drawing.dll /reference:System.Windows.Forms.dll "$PSScriptRoot\agentcode.cs"
if($LASTEXITCODE){throw 'Desktop compilation failed'}
$shell=New-Object -ComObject WScript.Shell
foreach($folder in 'Desktop','Programs'){
    $shortcut=$shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath($folder)) 'agentcode.lnk'))
    $shortcut.TargetPath=$exe
    $shortcut.IconLocation="$exe,0"
    $shortcut.Description='agentcode'
    $shortcut.WorkingDirectory=$dest
    $shortcut.Save()
}
Write-Output "Installed $exe"
