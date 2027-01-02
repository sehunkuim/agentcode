"""Exercise the non-Git checker in a disposable workspace only."""
import tempfile, os, pathlib, time
from unittest.mock import patch
import turn
P=pathlib.Path
original=P.cwd()
with tempfile.TemporaryDirectory() as d:
 try:
  os.chdir(d)
  env=P('client/lib/python/site-packages')
  env.mkdir(parents=True)
  (env/'unrelated.py').write_text('dependency')
  folder=P('experiments/sources/version120')
  folder.mkdir(parents=True)
  target=folder/'selection.py'
  target.write_text('x = 1\n')
  old=P('remove.py')
  old.write_text('old = 1\n')
  for i in range(3020):
   (folder/('v%d.txt'%i)).write_text('identical')
  start=time.time()
  check=turn.Changes()
  assert len(check.start)==3022 and not check.limit and not check.head
  assert len({id(v) for v in check.before.values()})==3
  assert target.as_posix() in turn.workspace_index()[0]
  print('scan',round(time.time()-start,2))
  target.write_text('x = 222\n')
  old.unlink()
  P('check_version.py').write_text('new = 42\n')
  (env/'unrelated.py').write_text('ignored')
  with patch.object(turn,'emit') as report:
   check.refresh()
   rows={c['file']:c for c in report.call_args.kwargs['changes']}
   assert set(rows)=={target.as_posix(),'remove.py','check_version.py'}
   assert rows[target.as_posix()]['snapshot']==['x = 1'+os.linesep,'x = 222'+os.linesep]
   assert rows['remove.py']['deleted'] and rows['check_version.py']['added']==1
   assert not P('.git').exists()
   with patch.object(turn,'SCAN_CAP',1):
    check.refresh()
    assert all(not c['deleted'] or c['file']=='remove.py' for c in report.call_args.kwargs['changes'])
  print('PASS non-Git checkpoints, duplicate storage, new/edit/delete, partial index and dependency exclusion')
 finally:os.chdir(original)

# The traversal deliberately never sees the edited folder. Force a second
# scan to drop the command-only file as well, as when a directory grows.
with tempfile.TemporaryDirectory() as d, patch.object(turn,'emit') as report:
 try:
  os.chdir(d)
  P('deep').mkdir()
  edit=P('deep/modify.py')
  edit.write_bytes(b'original')
  os.utime(edit,(100,100))
  new=P('deep/eval_suite.py')
  late=P('deep/late.py')
  late.write_bytes(b'unknown')
  command=P('command.py')
  command.write_bytes(b'before')
  def index():
   st=command.stat()
   return {'command.py':(st.st_mtime_ns,st.st_size)},True
  with patch.object(turn,'workspace_index',side_effect=index):
   tracker=turn.Changes()
   def note(path,status='inProgress'):
    tracker.note_activity(dict(type='Edit',path=str(path.absolute()),status=status))
   note(edit)
   note(new)
   edit.write_bytes(b'edited')
   new.write_bytes(b'first')
   late.write_bytes(b'after')
   note(late,'completed')
   command.write_bytes(b'after shell')
   def refresh():
    tracker.refresh()
    return {c['file']:c for c in report.call_args.kwargs['changes']}
   rows=refresh()
   assert rows['deep/modify.py']['snapshot']==['original','edited']
   assert rows['deep/eval_suite.py']['snapshot']==['','first']
   assert rows['command.py']['snapshot']==['before','after shell']
   assert not rows['deep/late.py'].get('snapshot') and not rows['deep/late.py']['added']
   note(late)
   note(new)
   new.write_bytes(b'final replacement')
   with patch.object(turn,'workspace_index',side_effect=lambda:({},True)):
    rows=refresh()
    assert rows['deep/eval_suite.py']['snapshot']==['','final replacement']
    assert 'command.py' in rows and not rows['deep/late.py']['patch']
    new.unlink()
    edit.unlink()
    rows=refresh()
    assert 'deep/eval_suite.py' not in rows
    assert rows['deep/modify.py']['deleted']
    assert rows['deep/modify.py']['snapshot']==['original','']
    note(P('../outside.py'))
    note(P('.ssh/id_rsa'))
    note(P('deep/model.pt'))
    assert len(tracker.explicit)==3
    for i in range(55):
     f=P('generated%d.txt'%i)
     f.write_bytes(b'data')
    with patch.object(turn,'workspace_index',return_value=({f.name:(tracker.started_at+i,4) for i,f in enumerate(P('.').glob('*.txt'))},True)):
     rows=refresh()
     assert len(rows)==50 and 'deep/modify.py' in rows and 'command.py' in rows
  with patch.object(turn,'workspace_index',side_effect=lambda:({},False)):
   tracker=turn.Changes()
   note(late,'completed')
   assert 'snapshot' not in refresh()['deep/late.py']
  print('PASS capped non-Git direct writes, edits, late metadata, shifted scans, reversions, exclusions and review priority')
 finally:os.chdir(original)

with tempfile.TemporaryDirectory() as d, patch.object(turn,'emit') as report, patch.object(turn,'workspace_index',side_effect=lambda:({},True)):
 try:
  os.chdir(d)
  P('DemoApp').mkdir()
  P('DemoApp/.gitignore').write_bytes(b'build/\n')
  os.utime('DemoApp/.gitignore',(100,100))
  tracker=turn.Changes()
  for command in [
    "/bin/bash -lc \"cd DemoApp; cat > verify.py <<'PY'\nprint('a > b')\nPY\"",
    "cd DemoApp; du -sh data/raw | grep part; cat >> .gitignore <<'EOF'\n*.tmp\nEOF",
    "cd DemoApp; ssh orion 'cd data; cat > remote.py' <<'PY' > previous.sha256\nprint('hello')\nPY",
    "cd DemoApp; cat > $output; cat > ../../outside; cat > .ssh/secret"
  ]: tracker.note_activity(dict(type='commandExecution',status='started',cwd=d,command=command))
  assert tracker.explicit=={'DemoApp/verify.py','DemoApp/.gitignore','DemoApp/previous.sha256'},tracker.explicit
  P('DemoApp/verify.py').write_bytes(b'print(2)\n')
  P('DemoApp/.gitignore').write_bytes(b'build/\n*.tmp\n')
  tracker.refresh()
  rows={c['file']:c for c in report.call_args.kwargs['changes']}
  assert rows['DemoApp/verify.py']['snapshot']==['','print(2)\n']
  assert rows['DemoApp/.gitignore']['snapshot']==['build/\n','build/\n*.tmp\n']
  print('PASS capped shell redirect checkpoints, cwd, append, heredoc and remote path isolation')
 finally:os.chdir(original)

# Replaying the entire workspace state on every log write used to exhaust
# SSH history. Never throttle the final state or an explicit edit.
with tempfile.TemporaryDirectory() as d:
 try:
  os.chdir(d)
  target=P('scheduler.py')
  target.write_text('before')
  log=P('metrics.csv')
  log.write_text('before')
  tracker=turn.Changes()
  tracker.explicit.add('scheduler.py')
  with patch.object(turn,'emit',return_value=240000) as report:
   target.write_text('after')
   for i in range(100):
    log.write_text('row'+str(i)*i)
    tracker.refresh(background=True)
   assert 1<report.call_count<50,report.call_count
   count=report.call_count
   target.write_text('explicit edit')
   tracker.refresh(background=True)
   assert report.call_count==count+1
   log.write_text('final metric')
   tracker.refresh(background=True)
   assert report.call_count==count+1
   tracker.refresh()
   assert report.call_count==count+2
   rows={c['file']:c for c in report.call_args.kwargs['changes']}
   assert rows['scheduler.py']['snapshot']==['before','explicit edit']
   assert rows['metrics.csv']['snapshot']==['before','final metric']
   print('PASS repeated previews coalesced, explicit edit and final log kept')
 finally:
  os.chdir(original)
