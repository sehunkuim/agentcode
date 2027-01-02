"""A chat shares a workspace with builds, experiments and manual edits."""
import os
import subprocess
import tempfile
from pathlib import Path
from unittest.mock import patch

import turn


def verify(git):
    target=Path('demo/classifier/model.py')
    target.parent.mkdir(parents=True)
    target.write_bytes(b'old\n')
    noise=['training/results/mem.csv','training/results/server.log','other-app/standby/next.log']
    noise+=['tools/demo-web/.next/'+n for n in (
        'trace','trace-build','types/routes.d.ts','types/validator.ts',
        'types/cache-life.d.ts','types/root-params.d.ts','diagnostics/framework.json',
        'diagnostics/build-diagnostics.json','package.json')]
    for name in noise+['same-folder.py','read.py','other.py','source.txt','delete.txt']:
        path=Path(name)
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_bytes(b'initial\n')
    if git:
        def run(*args):
            subprocess.run(['git','-c','user.name=Fixture','-c','user.email=test@example.invalid',
                            '-c','commit.gpgSign=false','-c','core.autocrlf=false','-c','core.hooksPath=disabled',
                            *args],check=True,stdout=subprocess.DEVNULL)
        run('init','-q')
        run('add','.')
        run('commit','-qm','baseline')
    tracker=turn.Changes(attributed_only=True)
    assert bool(tracker.head)==git
    def shell(cmd):
        tracker.note_activity(dict(type='commandExecution',status='started',command=cmd))
    def scan():
        tracker.refresh(background=True)
        data=emit.call_args.kwargs
        assert not data['overflow'] and not data['ownedOverflow']
        assert all(c['attributed'] for c in data['changes'])
        return {c['file']:c for c in data['changes']}
    with patch.object(turn,'emit',return_value=80) as emit:
        shell("grep -n model demo/classifier/model.py; cat read.py")
        shell("grep '>' read.py")
        shell("python3 - <<'PY'\nprint(open('source.txt').read())\n# x > read.py\nPY")
        shell("ssh other 'echo 3 > other.py'")
        for name in noise:Path(name).write_bytes(b'background\n')
        with patch.object(tracker,'index',side_effect=AssertionError('idle rescan')):
            tracker.refresh(background=True)
        emit.assert_not_called()
        for name in ['read.py','other.py','source.txt','same-folder.py']:
            Path(name).write_bytes(b'not ours')
        for i in range(65):
            Path('tools/demo-web/.next',str(i)+'.json').write_text('build')
        tracker.note_activity(dict(type='Edit',path=str(target.resolve()),status='inProgress'))
        target.write_bytes(b'edited\n')
        rows=scan()
        assert list(rows)==[target.as_posix()]
        assert rows[target.as_posix()]['snapshot']==['old\n','edited\n']
        target.write_bytes(b'old\n')
        assert not scan()
        shell("cd demo/classifier; sed -i 's/old/new/' model.py")
        shell("echo test | tee out.csv; echo 'test' > out.log")
        shell("python3 - <<'PY'\nfrom pathlib import Path\np=Path('result.py')\np.write_text('x')\nopen('record.json','w').write('{}')\nPY")
        shell("python -c \"open('literal.txt','a').write('x')\"")
        shell("apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: added.py\n+data\n*** End Patch\nPATCH")
        tracker.note_activity(dict(type='fileChange',files=['delete.txt'],status='completed'))
        tracker.note_activity(dict(type='Write',file_path='explicit.csv',status='started'))
        tracker.note_activity(dict(type='Write',file_path='other.py',status='declined'))
        expected={'out.csv','out.log','result.py','record.json','literal.txt','added.py','explicit.csv',target.as_posix()}
        for f in expected:Path(f).write_bytes(b'new\n')
        Path('delete.txt').unlink()
        rows=scan()
        assert rows.keys()==expected|{'delete.txt'},rows.keys()
        assert rows['delete.txt']['deleted'] and rows['result.py']['snapshot']==['','new\n']
        count=emit.call_count
        Path(noise[0]).write_text('another process')
        tracker.refresh()
        assert emit.call_count==count
        print('PASS', 'Git' if git else 'non-Git','read-only 12 -> 0, edit + 77 external -> 1, explicit CSV/log, shell, Python, revert, delete, no overflow')


if __name__=='__main__':
    old=Path.cwd()
    for git in [False,True]:
        with tempfile.TemporaryDirectory() as d:
            try:
                os.chdir(d)
                verify(git)
            finally:
                os.chdir(old)
