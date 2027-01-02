"""Build a shareable Windows setup from the packaged app and pinned, clean server archive."""
import hashlib, os, tarfile, zipfile
from pathlib import Path
studio = Path(__file__).resolve().parents[1]
app = Path(os.environ['LOCALAPPDATA']) / 'Programs/agentcode'
archive = studio / 'dist/reh.tar.gz'
assert hashlib.sha256(archive.read_bytes()).hexdigest() == '391348e8fcecce9a6a14907d9663d5d0a67726abb2a001a71aaabe2616613489'
out = studio / 'dist/win/share.zip'
def add(name, data):
    assert not name.startswith('/') and '..' not in name.split('/') and ':' not in name
    parts = name.lower().split('/')
    forbidden = {'.git', '.ssh', '.aws', '.azure', '.kube', '.codex', '.claude', '.gemini',
                 '.agentcode', '.agcode', 'webview2', 'logs', 'ssh-turns', 'accounts'}
    private = {'connection.token', 'install.json', 'agy.exe', 'known_hosts', 'authorized_keys',
               'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa', 'auth.json', 'credentials.json',
               'credentials', '.netrc', '.npmrc', '.git-credentials', 'cookies', 'login data'}
    if (forbidden.intersection(parts) or parts[-1] in private or parts[-1].startswith('.env')
            or parts[-1].endswith(('.key','.pem','.log','.pid','.sqlite','.sqlite3','.vsix','.pfx','.ppk','.p12'))):
        raise ValueError('Refusing to distribute private or local file: ' + name)
    if name.endswith(('.js','.mjs','.py','.json','.css','.html','.txt','.md')):
        assert os.environ['USERPROFILE'].lower().encode() not in data.lower().replace(b'\\',b'/').replace(b'//',b'/').replace(b'/',b'\\'), name
    z.writestr(name, data)
with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=4) as z:
    for name in ['agentcode.exe','agentcode.ico','node.exe','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll']:
        add(name,(app/name).read_bytes())
    for name in ['server.mjs','ports.mjs','addons.py','skills.py','ssh-auth.mjs','ssh-prompt.exe','launch.mjs','extension-host.mjs','ssh-runtime.mjs','ssh-runtime.py','chat.mjs','reviews.mjs','backend.mjs','files.py','rpc.py','turn.py','agent-lease.py','ssh-terminal.py','ssh-notebook.py','ssh-notebook.mjs','style.css','index.html','client.js','package.json']:
        # Warm upgrades may have a compact, syntax-equivalent adapter for an
        # old process. A clean installation always uses the original sources.
        source=studio if name in ('turn.py','rpc.py') else app/'studio'
        add('studio/'+name,(source/name).read_bytes())
    for folder in ['src','licenses','extensions','studio/dist/out','studio/node_modules']:
        for f in sorted((app/folder).rglob('*')):
            if f.is_file() and not f.is_symlink():
                name=f.relative_to(app).as_posix()
                if not name.startswith('studio/dist/out/compat/'): add(name,f.read_bytes())
    with tarfile.open(archive,'r:gz') as tar:
        for f in tar:
            if f.isfile() and Path(f.name).name == '.npmrc': continue
            if f.isfile(): add('host/'+f.name.removeprefix('./'),tar.extractfile(f).read())
            else: assert f.isdir(),f.name
    z.writestr('studio/install.json','{"workspace":"","tools":[]}')
    z.writestr('Setup-Jupyter.cmd',b'@echo off\r\ncd /d "%~dp0"\r\nnode.exe studio\\setup-jupyter.mjs\r\nif errorlevel 1 pause\r\n')
    z.write(studio/'windows/setup-jupyter.mjs','studio/setup-jupyter.mjs')
    print(len(z.namelist()), 'files')
print(out,out.stat().st_size)

