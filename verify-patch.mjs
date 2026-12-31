import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const [mode, dir, ...extra] = process.argv.slice(2);
if (mode === '--help' || !['original','patched'].includes(mode) || !dir || extra.length) {
  console.error('Usage: node verify-patch.mjs original|patched PATH_TO_TRUSTED_DREAMSHIFT_CHECKOUT');
  process.exit(mode === '--help' ? 0 : 2);
}
const expected = {
  original: ['90c440716d46542b68f1db070f1950f3d4fcd3a869141599004505be86ea84f9',
             '8c812e01e77644fb2cff57fc128c72ddcf28aa912b5a4a24a3b5381df6522060'],
  patched: ['33ac3fcd59b28610544165f314e16745910b86c2b15ecb7eb159f24ac57edaf7',
            '53748a620090f2961cbd1fdbc1e6f02fd061fe7348fed8981089b0853f989924']
};
const root = resolve(dir);
for (const [i,file] of ['web/App.tsx','web/tasksync.ts'].entries()) {
  const source = readFileSync(join(root, file), 'utf8').replaceAll('\r\n','\n');
  assert.equal(createHash('sha256').update(source).digest('hex'), expected[mode][i], 'Unexpected version of '+file);
}
const sync = await import(pathToFileURL(join(root, 'web/tasksync.ts')).href);
const fixed = mode === 'patched';
const reads = fixed ? new sync.TaskReads() : null;
const make = (id, status = 'archived') => ({ id, status, createdAt: 1, updatedAt: 2 });
const other = make('active', 'working');
const results = [];
for (const kind of ['active', 'archive', 'search', 'detail', 'side']) {
  const ticket = reads?.open();
  const stale = make('gone', kind === 'active' ? 'working' : 'archived');
  const rows = kind === 'active' ? [stale,other] : [stale];
  let live = [stale, other];
  reads?.deleted(stale.id);
  live = live.filter(row => row.id !== stale.id);
  if (kind === 'active') {
    live = fixed ? ticket.active(live, rows, 5) : sync.mergeLoaded(live, rows, 5, false);
  } else {
    live = sync.mergeSome(live, fixed ? ticket.keep(rows) : rows);
  }
  ticket?.close();
  const immediate = live.some(row => row.id === stale.id);
  for (let i = 0; i < 120; i++) live = sync.mergeLoaded(live, [other], 100 + i * 60000, false);
  const retained = live.some(row => row.id === stale.id);
  assert.equal(immediate, !fixed);
  assert.equal(retained, !fixed && kind !== 'active');
  assert.equal(live.filter(row => row.id === other.id).length, 1);
  results.push({kind, immediate, after120: retained});
}
const rows = Array.from({length: 100}, (_, i) => make('gone-' + i));
const batch = reads?.open();
for (const row of rows) reads?.deleted(row.id);
let current = sync.mergeSome([], fixed ? batch.keep(rows) : rows);
batch?.close();
for (let i = 0; i < 120; i++) current = sync.mergeLoaded(current, [], 100 + i * 60000, false);
assert.equal(current.length, fixed ? 0 : 100);
if (fixed) {
  const old = reads.open(), second = reads.open();
  reads.deleted('same');
  const again = reads.open();
  const stale = make('same');
  const fresh = {...make('same','working'), title: 'Recreated'};
  assert.deepEqual(old.active([fresh], [stale], 99), [fresh]);
  assert.deepEqual(second.keep([stale, other]), [other]);
  assert.deepEqual(again.keep([fresh]), [fresh]);
  for (const ticket of [old, second, again]) ticket.close();
}
console.log(JSON.stringify({mode, results, retainedFrom100: current.length}));
