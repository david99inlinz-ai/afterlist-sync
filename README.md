# Afterlist Sync

For the targeted Dreamshift fix, see the [patch and reproduction guide](PATCH.md). The independent library below can be used on its own.

Keep a client-side task list consistent when a slow archive page, search or detail lookup returns after a real-time deletion. A response may still contribute its other legitimate rows. An explicit later upsert can recreate the deleted ID without letting an earlier reply overwrite the new row.

## Embed the store

`index.mjs` is a dependency-free ES module and uses no Node APIs. Create one store per data source and client session. Register a request **before** dispatch, and carry its token through completion, cancellation or failure.

```js
import {TaskListStore} from './index.mjs';

const store = new TaskListStore();
store.upsert({id: 'one', archived: true, title: 'Old row'});
const page = store.begin({kind: 'archive'});
store.remove('one');  // Authoritative deletion event.

store.complete(page, [
  {id: 'one', archived: true, title: 'Old row'},
  {id: 'two', archived: true, title: 'Normal row'}
]);
console.log(store.snapshot().archived.map(row => row.id)); // ['two']
```

| Method | Effect |
| --- | --- |
| `begin({kind, id?})` | Creates a store-local integer token. Kinds are active, archive, search and detail. Detail requires its target ID. |
| `complete(token, rows)` | Accepts a validated batch once. Returns false for an inactive token or a superseded active snapshot. True means the batch was processed; stale individual rows can still be ignored. |
| `cancel(token)`, `fail(token)` | Retire that request. Later callbacks cannot update the store. Return true only on first retirement. These methods do not cancel the caller's transport. |
| `upsert(row)` | Accept an authoritative live replacement, including recreation or a change of archive status. Supply the complete row. |
| `remove(id)` | Record an authoritative deletion, even when the ID is not yet cached. |
| `snapshot()` | Return independent JSON data as `{active, archived}`, each sorted by case-sensitive ID. |

Rows have a nonblank string `id`, boolean `archived`, and optional plain JSON fields. Archive pages contain archived rows only; an active full response contains active rows only. Search and detail can return either kind. Row equality for deduplication ignores object-key order and respects array order.

## Reconciliation rules

- Request **start** and live events share one local logical sequence. A reply cannot replace a row already observed through a later-started request or a subsequent live event. Timestamps on rows are ordinary payload data.
- A full active response replaces older active membership, including removing absent active rows. It protects newer live or fetched rows. An older active response never overrides a newer accepted full response.
- Archive, search and detail responses are partial. Omission does not remove rows. Detail results may be empty and may contain only the requested ID. Partial results merge into the common cache, not a separate per-search ranking.
- Deletion marks persist for the life of the store. Even a later fetch cannot by itself establish recreation. An ordered, authoritative live upsert clears the mark. Requests begun before that upsert cannot replace the recreated row.
- A response is validated and copied before any update. Conflicting duplicates or invalid rows reject the whole batch and leave the token pending for correction or failure handling. Identical duplicates are collapsed. Input arrays and returned snapshots can be changed without changing the store.

The caller must deliver live events in authoritative order, supply complete active snapshots, and report deletions and recreations. If an application only receives stale caches or loses live events, local request order cannot prove the server's current state. Cross-client synchronization, missed-event recovery, persistent storage, query ranking and transport cancellation belong to the caller. Rebuild a store from a trusted snapshot when changing its session. Per-ID sequence marks, including deletions, are retained intentionally; memory grows with the number of distinct IDs seen.

## Replay a trace offline

Requires Node.js 18+ for the CLI and tests. No packages or service endpoints are needed.

```sh
node cli.mjs example.json
node cli.mjs - < example.json
node --test test.mjs
```

The CLI accepts one UTF-8 object with an `events` array. A `begin` event has a unique string `key` and a `kind` (plus `id` for detail). Use that key in `complete`, `cancel` or `fail`. A completion carries `rows`. Use `upsert` with a `row`, `delete` with an `id`, and optional `checkpoint` events with a `name`. Output is `{"final":{"active":[],"archived":[]},"checkpoints":[]}` with the actual rows filled in. Invalid traces exit 2 and print no partial result. `replay(document)` provides the same result as a library function.

The example deletes an old row while three requests are pending. At the first checkpoint the archive contains only the unrelated normal row. After a live recreation, both delayed replies arrive: the new active row and the unrelated archived row survive. All rows use the same timestamp.

## Provenance

[Dreamshift issue #9142](https://github.com/dreamshiftdev/dreamshift/issues/9142) motivated this independent offline implementation. The [pinned upstream revision](https://github.com/dreamshiftdev/dreamshift/commit/5c65ab4e66ba0740e796735737ba7c8bb4db9b8e) identifies the reference application. The regression suite uses invented rows and a simple unguarded merge as a control. It tests this store, not a running Dreamshift instance or a browser.

[MIT license](LICENSE) · Copyright 2026 david99inlinz-ai
