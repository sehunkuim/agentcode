import assert from 'node:assert/strict';
import { ReviewQueue, LIMIT } from './reviews.mjs';
const q = new ReviewQueue();
const local = { host: 'Local', root: 'repo', agent: 'codex' };
const remote = { ...local, host: 'ssh' };
const t = { changes: [] },
	versions = new Map();
const files = Array.from({ length: 51 }, (_, i) => ({
	file: i + '.py',
	stamp: String(i),
	snapshot: ['v1', 'v2'],
	patch: '-v1\n+v2',
}));
q.ingest(local, t, files, versions);
assert.equal(q.automatic, 1);
assert.equal(q.entries.size, LIMIT);
assert.equal(t.changes.length, 50);
assert.equal(q.list(local).at(-1).file, '1.py');
const id = q.list(local)[0].reviewId;
q.accept([id]);
q.ingest(local, t, files, versions);
assert.equal(q.pair(id), undefined);
assert.equal(t.changes.length, 49);
q.save(local, '1.py', ['v2', 'v3']);
assert.deepEqual(q.pair(q.list(local)[0].reviewId), ['v1', 'v3']);
assert.equal(t.changes.length, 48);
q.save(remote, '1.py', ['a', 'b']);
assert.equal(q.list(remote).length, 1);
q.save(local, '1.py', ['v3', 'v1']);
assert.equal(q.list(local).length, 48);
assert.equal(q.list(remote).length, 1);
q.save(local, 'big', ['x'.repeat(119000), 'y'.repeat(119000)]);
assert.ok(q.list(local)[0].patch.length <= 24000);
assert.throws(() => q.save(local, 'oversize', ['x'.repeat(240001), '']));
console.log(
	'PASS 50 files, automatic acceptance, release, repeated saves, revert, workspace isolation and size limits',
);
