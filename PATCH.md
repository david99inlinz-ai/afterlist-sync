# Dreamshift patch and reproducible control

[Issue 9142](https://github.com/dreamshiftdev/dreamshift/issues/9142) describes a real-time deletion followed by a stale list response. [Upstream pull request 9143](https://github.com/dreamshiftdev/dreamshift/pull/9143) is a separate proposal. The included patch is an independent alternative for [revision 5c65ab4e](https://github.com/dreamshiftdev/dreamshift/tree/5c65ab4e66ba0740e796735737ba7c8bb4db9b8e). Use a clean checkout of that exact revision. Do not stack it on a different fix.

## Impact

The active list periodically loads with archive inclusion turned off. A delayed archive page, archive search, detail or side-panel response can put a deleted archived row back in the client. The periodic active-only refresh keeps cached archived rows. In an offline reproduction, all 100 stale archived rows survived 120 such refreshes. A stale active row disappeared at the next successful refresh. The test counts synthetic refresh calls, with no wall-clock wait. These results concern local list consistency. They do not demonstrate that a service restored any deleted data.

## Apply and check

From this repository with Git and Node.js 24, set `CHECKOUT` to the location of a trusted, clean Dreamshift checkout. The example uses a POSIX shell. The verifier imports the checkout's task sync module and its text helper, so use a source tree you trust.

```sh
PATCH="$PWD/dreamshift.patch"
git -C "$CHECKOUT" rev-parse HEAD
node verify-patch.mjs original "$CHECKOUT"
git -C "$CHECKOUT" apply --check "$PATCH"
git -C "$CHECKOUT" apply "$PATCH"
node verify-patch.mjs patched "$CHECKOUT"
git -C "$CHECKOUT" apply --reverse --check "$PATCH"
```

To undo only the local patch before making other edits, use `git -C "$CHECKOUT" apply --reverse "$PATCH"`. The standalone store in this repository works without a checkout.

The verifier checks the two target files against their expected SHA-256 digests after normalizing CRLF. It exercises the actual list merge functions with artificial rows and delivery order. The expected `retainedFrom100` is 100 before the patch and 0 afterward. It also checks independent outstanding reads and a later recreation of the same ID. It neither starts the application nor contacts a server.

## Request lifetime

Each read has its own set of deletions received after dispatch. A completion drops those IDs and can still contribute unrelated rows. On a full active refresh, a live replacement for the same ID survives. Closing a read detaches it from future deletes. No timeout or client-clock comparison retires a deletion while a response is outstanding. Callers must complete, cancel or fail requests to release their state.

The patch changes the recurring active load, archive pagination and search, and the main and side detail reads. It assumes ordered deletion events and fresh reads after deletion. It cannot fix missing events, remove stale service caches, or reconcile independently persisted client stores. The standalone store retains explicit deletion markers across future reads and requires an authoritative upsert for recreation.

## Checks and provenance

The patch applied and reversed byte-for-byte with Git line-ending conversion disabled. Local tests also exercised the five edited callbacks in isolation using synthetic promises and mocked state updates. All five paths reintroduced the deleted row before the fix and none did afterward. TypeScript 5.9.3 checked the sync module and transpiled both versions of App.tsx. Full application type checking, UI rendering, live transport and upstream test suites were outside this test.

The patch contains context from Dreamshift. Its original MIT notice is in [UPSTREAM-LICENSE](UPSTREAM-LICENSE). The independent implementation and patch additions use [MIT](LICENSE).
