import fs from 'node:fs';
import readline from 'node:readline';
import {knownHost,spawnSsh} from './backend.mjs';

export function attachNotebook(ws){
 let child,started=false;
 const timeout=setTimeout(()=>ws.close(),15000);
 const fail=error=>{if(ws.readyState===1){ws.send(JSON.stringify({error}));ws.close()}};
 ws.on('close',()=>{
  clearTimeout(timeout);
  if(child){
   child.stdin.end();
   setTimeout(()=>{if(child.exitCode===null)child.kill()},5000).unref();
  }
 });
 ws.on('message',raw=>{
  try{
   const q=JSON.parse(raw);
   if(started){
    if(!child?.stdin.writable)return fail('SSH 연결이 끊겼습니다.');
    if(typeof q.code==='string'||q.interrupt||q.close)child.stdin.write(JSON.stringify(q)+'\n');
    return;
   }
   started=true;
   clearTimeout(timeout);
   if(!knownHost(q.host)||q.host==='Local'||typeof q.root!=='string'||!q.root.startsWith('/')||
      typeof q.directory!=='string'||q.directory.startsWith('/')||q.directory.split('/').includes('..'))return fail('Invalid SSH notebook folder');
   const source=fs.readFileSync(new URL('./ssh-notebook.py',import.meta.url)).toString('base64');
   const python='p="$HOME/.agcode/jupyter/bin/python"; if [ ! -x "$p" ] || ! "$p" -c "import ipykernel" 2>/dev/null; then p=python3; fi; ';
   const cmd=q.setup===true?
    `set -e
d="$HOME/.agcode/jupyter"
umask 077
if python3 -c 'import venv,ensurepip' 2>/dev/null; then
 python3 -m venv "$d"
 "$d/bin/python" -m pip install --disable-pip-version-check --no-input --retries 2 -q ipykernel
elif command -v uv >/dev/null 2>&1; then
 test -x "$d/bin/python" || uv venv "$d"
 uv pip install --python "$d/bin/python" ipykernel
else
 echo '{"error":"python3-venv 또는 uv가 필요합니다. 서버의 Python 설치를 확인하세요."}'
 exit 1
fi
"$d/bin/python" -c 'import ipykernel,jupyter_client'
echo '{"installed":true}'`
    :python+'exec "$p" -u -c "import sys,base64;exec(base64.b64decode(sys.stdin.buffer.readline()))"';
   child=spawnSsh(q.host,['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10','-o','ServerAliveInterval=10','-o','ServerAliveCountMax=3',q.host,cmd],
    {windowsHide:true,stdio:['pipe','pipe','pipe']});
   child.stdin.on('error',()=>{});
   let reason='';
   child.stderr.on('data',buf=>{
    const text=buf.toString();
    if(/No space left|Disk quota exceeded/i.test(text))reason='서버 저장 공간이 부족합니다.';
    else if(/Permission denied|not writable/i.test(text))reason='SSH 인증 또는 서버 홈 폴더 쓰기 권한을 확인하세요.';
    else if(/connection refused|temporary failure|timed out|name resolution|CERTIFICATE_VERIFY_FAILED/i.test(text))reason='서버 네트워크와 패키지 저장소 연결을 확인하세요.';
   });
   let result=false;
   child.on('error',()=>fail('SSH Jupyter를 시작하지 못했습니다.'));
   readline.createInterface({input:child.stdout}).on('line',line=>{
    if(ws.readyState!==1)return;
    try{
     const data=JSON.parse(line);
     if(data.kernels||data.installed||data.error)result=true;
     if(line.length>16000000||ws.bufferedAmount>16000000)return fail('셀 출력이 너무 큽니다.');
     ws.send(line);
    }catch{}
   });
   child.on('close',()=>{
    if(result)ws.close();
    else fail(reason||(q.setup?'SSH 서버에 python3-venv와 pip 설치 권한을 확인하세요.':'SSH Jupyter 연결이 종료됐습니다. SSH 연결과 Python 환경을 확인하세요.'));
   });
   if(!q.setup)child.stdin.write(source+'\n'+JSON.stringify({root:q.root,directory:q.directory,kernel:q.kernel})+'\n');
  }catch{fail('SSH Jupyter 요청에 실패했습니다.')}
 });
}
