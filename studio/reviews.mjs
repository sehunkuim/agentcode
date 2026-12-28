import { randomUUID } from 'node:crypto';
import { structuredPatch } from 'diff';

export const LIMIT = 50;
const PAIR_LIMIT = 240000;
const size = (pair) => Buffer.byteLength(pair[0]) + Buffer.byteLength(pair[1]);
const fileKey = (s, file) => JSON.stringify([s.host, s.root, s.host === 'Local' ? file.toLowerCase() : file]);

// Compute only the visible part of a patch. Never write to the working tree or Git index.
function compare(file, pair) {
	const [before, after] = pair.map((text) => text.replaceAll('\r\n', '\n'));
	const change = { file, deleted: false, patch: '', added: 0, removed: 0, snapshot: pair };
	const diff = structuredPatch(file, file, before, after, '', '', {
		context: 3,
		timeout: 55,
		maxEditLength: 2400,
	});
	if (!diff) return change;
	for (const h of diff.hunks) {
		change.added += h.lines.filter((line) => line.startsWith('+')).length;
		change.removed += h.lines.filter((line) => line.startsWith('-')).length;
		if (change.patch.length < 24000)
			change.patch += [
				'@@ -' + h.oldStart + ',' + h.oldLines + ' +' + h.newStart + ',' + h.newLines + ' @@',
				...h.lines,
				'',
			].join('\n');
	}
	change.patch = change.patch.slice(0, 24000).trimEnd();
	return change;
}

export class ReviewQueue {
	entries = new Map();
	automatic = 0;
	revision = 0;
	subscribers = new Set();

	// Attached snapshots already live in the turn. Store references only once.
	pack() {
		return { automatic: this.automatic, rows: [...this.entries.values()].map(({ source, turn, change }) =>
			turn ? [source, turn.id, change.reviewId] : [source, null, change]) };
	}
	static restore(s, turns, { automatic, rows }) {
		const queue = new ReviewQueue();
		queue.automatic = automatic;
		const byId = new Map(turns.map(t => [t.id, t]));
		for (const [source, id, value] of rows) {
			const turn = byId.get(id);
			const change = turn ? turn.changes.find(c => c.reviewId === value) : value;
			if (change?.file) queue.entries.set(fileKey(s, change.file), { host:s.host, root:s.root, source, turn, change });
		}
		return queue;
	}

	discard(key, auto = false) {
		const entry = this.entries.get(key);
		if (!entry) return;
		this.entries.delete(key);
		this.revision++;
		if (auto) this.automatic++;
		if (entry.turn) {
			entry.turn.changes = entry.turn.changes.filter((c) => c.reviewId !== entry.change.reviewId);
		}
	}
	accept(ids) {
		const allowed = new Set(ids);
		for (const [key, e] of this.entries) if (allowed.has(e.change.reviewId)) this.discard(key);
	}
	ingest(s, t, changes, versions = new Map(), overflow = []) {
		// A running agent sends complete snapshots. Repeated notifications must not reopen accepted files.
		const present = new Set([...changes.map((c) => c.file), ...overflow]);
		for (const file of versions.keys()) {
			if (present.has(file)) continue;
			const key = fileKey(s, file);
			if (this.entries.get(key)?.turn === t) this.discard(key);
			versions.delete(file);
		}
		for (const file of overflow) {
			if (versions.get(file) === 'overflow') continue;
			this.discard(fileKey(s, file));
			this.automatic++;
			this.revision++;
			versions.set(file, 'overflow');
		}
		for (const incoming of changes) {
			const { file } = incoming;
			const version = incoming.stamp ?? incoming.patch;
			if (versions.has(file) && versions.get(file) === version) continue;
			versions.set(file, version);
			const key = fileKey(s, file),
				old = this.entries.get(key);
			let change = { ...incoming, patch: (incoming.patch || '').slice(0, 24000) };
			if (change.snapshot && size(change.snapshot) > PAIR_LIMIT) delete change.snapshot;
			if (old?.change.snapshot && change.snapshot) {
				const [start, end] = old.change.snapshot;
				const pair = [start, change.snapshot[1]];
				if ((end === change.snapshot[0] || (old.turn === t && t)) && size(pair) <= PAIR_LIMIT) {
					if (start === pair[1]) {
						this.discard(key);
						continue;
					}
					change = { ...change, ...compare(file, pair), deleted: incoming.deleted };
				}
			}
			this.discard(key);
			change.reviewId = randomUUID();
			change.canCompare = !!change.snapshot;
			if (t) t.changes.push(change);
			this.revision++;
			this.entries.set(key, { host: s.host, root: s.root, source: s.agent, turn: t, change });
			if (this.entries.size > LIMIT) this.discard(this.entries.keys().next().value, true);
		}
	}
	save(s, file, pair) {
		if (
			typeof file !== 'string' ||
			!file ||
			!Array.isArray(pair) ||
			pair.length !== 2 ||
			pair.some((v) => typeof v !== 'string') ||
			size(pair) > PAIR_LIMIT
		)
			throw Error('Invalid editor comparison');
		if (pair[0] === pair[1]) return;
		this.ingest({ ...s, agent: 'editor' }, null, [compare(file, pair)]);
	}
	list(scope) {
		return [...this.entries.values()]
			.reverse()
			.filter((e) => e.host === scope.host && e.root === scope.root)
			.map(({ change, source, turn }) => ({
				turnId: turn?.id,
				file: change.file,
				reviewId: change.reviewId,
				added: change.added,
				removed: change.removed,
				deleted: change.deleted,
				canCompare: change.canCompare,
				patch: change.patch,
				source,
			}));
	}
	pair(id) {
		return [...this.entries.values()].find((e) => e.change.reviewId === id)?.change.snapshot;
	}
	detach(turn) {
		for (const e of this.entries.values()) if (e.turn === turn) e.turn = null;
	}
}
