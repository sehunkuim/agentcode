param([switch]$WithJupyter)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force -Path dist | Out-Null
$commit='e646868227c3e3a9e3f24277c8c7220be42c0be7'
if (!(Test-Path dist/compatible/.git)) {
    git -c advice.detachedHead=false clone --depth 1 --filter=blob:none --sparse --branch 1.143.1 https://github.com/microsoft/vscode.git dist/compatible
    if ($LASTEXITCODE) {throw 'VS Code checkout failed'}
}
if ((git -C dist/compatible rev-parse HEAD) -ne $commit) {throw 'VS Code source and extension runtime must match'}
if (!(Test-Path dist/compatible/src) -or !(Test-Path dist/compatible/extensions/ipynb/src)) {
    git -C dist/compatible sparse-checkout set src extensions/ipynb
    if ($LASTEXITCODE) {throw 'VS Code source checkout failed'}
}
git -C dist/compatible diff --quiet HEAD -- src/vs/workbench/browser
if ($LASTEXITCODE -eq 0) {
    git -C dist/compatible apply ../../compatible.patch
    if ($LASTEXITCODE) {throw 'Could not apply agentcode workbench changes'}
} else {
    git -C dist/compatible apply --check -R ../../compatible.patch
    if ($LASTEXITCODE) {throw 'The workbench checkout contains incompatible changes'}
}
$runtime = Join-Path $env:LOCALAPPDATA 'Programs\agentcode\host'
$data = Join-Path $env:LOCALAPPDATA 'agentcode\host'
$release='1.143.17232'
if (!(Test-Path "$runtime\out\server-main.js")) {
    $archive='dist\reh.tar.gz'
    if (!(Test-Path $archive)) {
        curl.exe -fL --retry 3 "https://github.com/VSCodium/vscodium/releases/download/$release/vscodium-reh-web-win32-x64-$release.tar.gz" -o $archive
        if ($LASTEXITCODE) {throw 'Could not download VSCodium server'}
    }
    if ((Get-FileHash $archive).Hash -ne '391348e8fcecce9a6a14907d9663d5d0a67726abb2a001a71aaabe2616613489') {throw 'VSCodium checksum mismatch'}
    New-Item -ItemType Directory -Force -Path $runtime | Out-Null
    tar.exe -xzf $archive -C $runtime
    if ($LASTEXITCODE) {throw 'Could not extract VSCodium'}
}
if ((Get-Content "$runtime\package.json" -Raw | ConvertFrom-Json).version -ne $release) {throw 'Incorrect extension runtime version'}
if (!$WithJupyter) {return}
$cli=@("$runtime\out\server-main.js",'--server-data-dir',$data,'--extensions-dir',"$data\extensions",'--telemetry-level','off')
$installed=& "$runtime\node.exe" @cli --list-extensions
if ($LASTEXITCODE) {throw 'Could not list extensions'}
foreach ($id in @('ms-python.python','ms-python.debugpy','ms-toolsai.jupyter','ms-toolsai.jupyter-renderers')) {
    if ($installed -notcontains $id) {
        & "$runtime\node.exe" @cli --install-extension $id --do-not-include-pack-dependencies
        if ($LASTEXITCODE) {throw "Could not install $id"}
    }
}
$python="$data\python\Scripts\python.exe"
if (!(Test-Path $python)) {
    python.exe -m venv "$data\python"
    if ($LASTEXITCODE) {throw 'Could not create the agentcode Python environment'}
}
if (!(Test-Path "$data\python\Lib\site-packages\ipykernel\__init__.py")) {
    & $python -m pip install ipykernel==7.4.0
    if ($LASTEXITCODE) {throw 'Could not install ipykernel'}
}
if (!(Test-Path "$env:APPDATA\jupyter\kernels\agentcode-local\kernel.json")) {
    $version=& $python -c "import sys;print('%d.%d'%sys.version_info[:2])"
    & $python -m ipykernel install --user --name agentcode-local --display-name "agentcode (Python $version)"
    if ($LASTEXITCODE) {throw 'Could not register the local kernel'}
}
