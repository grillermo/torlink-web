# Final whole-branch review fix report

## Files changed

- `src/download/queue.test.ts` — moved runtime queue/persistence imports after the temporary state-directory override and added deterministic cleanup after pending persistence writes.
- `src/server/http.test.ts` — verified exact uploaded bytes in the real metadata cache, covered a parameterized valid media type, and proved a wrong media type is rejected without caching.
- `src/server/http.ts` — rejected non-`application/x-bittorrent` uploads before binary-body ingestion while accepting normal media-type parameters.
- `src/web/components/UploadTorrentButton.tsx` — hid the programmatically triggered file input from assistive technology.
- `src/web/components/UploadTorrentButton.test.tsx` — asserted the hidden input's assistive-technology state without changing the visible picker-flow assertion.
- `.superpowers/sdd/2026-08-08-upload-torrent-file/final-fix-report.md` — recorded this combined fix wave and its verification.

## Finding fixes

1. **CRITICAL — queue test isolation**
   - `TORLINK_STATE_DIR` is assigned before any runtime import of `./persist`, `./history`, or `./queue`.
   - `AddHandlers` and `HistoryItem` remain type-only imports, so they are erased at runtime.
   - Existing mocks and test behavior are preserved.
   - `afterAll` waits behind the existing serialized queue/history persistence APIs before recursively removing the test state directory, preventing an in-flight `q.add()` write from recreating it after cleanup.

2. **IMPORTANT — real metadata-cache integration coverage**
   - The real-server upload success test reads `torrentMetaPath(body.id)` and asserts the stored bytes equal the request body.
   - Parser unit tests remain unchanged.

3. **IMPORTANT — content-type hardening**
   - `POST /api/torrents` normalizes the media type before `readBinary` and accepts `application/x-bittorrent` with parameters.
   - Missing or wrong media types are drained and rejected with the existing generic `400 { ok: false, error: "Not a valid .torrent file" }` response.
   - The focused real-server test posts valid torrent bytes as `text/plain` and verifies the metadata cache remains empty for that torrent ID.

4. **MINOR — accessibility**
   - The visually hidden file input now has `aria-hidden="true"`; the visible button still programmatically invokes its picker.
   - The focused component test verifies both the attribute and picker invocation.

## Commands and output summaries

- `npx vitest run src/server/http.test.ts -t "uploaded .torrent|wrong content type"` (RED) — the new wrong-content-type test failed as expected because the endpoint returned 200; the metadata success assertion passed.
- `npx vitest run src/web/components/UploadTorrentButton.test.tsx -t "opens the file picker"` (RED) — failed as expected because `aria-hidden` was absent.
- `npx vitest run src/download/queue.test.ts` — 1 file, 14 tests passed; a before/after temp-directory audit showed no new queue state directory after the cleanup barrier was added.
- `npx vitest run src/server/http.test.ts` — 1 file, 31 tests passed.
- `npx vitest run src/web/components/UploadTorrentButton.test.tsx` — 1 file, 4 tests passed.
- `npm test` — 49 files, 376 tests passed.
- `npm run typecheck` — `tsc --noEmit` exited 0.
- `git diff --check` — exited 0 with no whitespace errors.

## Self-review

- Re-read the combined diff against all four findings and the upload plan's wire responses, body cap, exact user-facing copy, and existing download flow.
- Confirmed no production types, queue shapes, parser behavior, dependencies, or unrelated files changed.
- Confirmed content-type validation occurs before `readBinary`, parameterized valid content types remain accepted, and rejection does not call torrent ingestion.

## Concerns

None.
