# Task 4 report: `uploadTorrent` client helper

## Files changed

- `src/web/api.ts` — added `TorrentUploadResponse` and `uploadTorrent(file)`.
  The helper posts the raw `File` to `/api/torrents`, maps parsed and duplicate
  responses, preserves the known 400/413 API error copy, and normalizes other
  failures to `Couldn't read that .torrent file.`.
- `src/web/api.test.ts` — added focused coverage for parsed, duplicate, known
  400/413 errors, an unexpected 500 response, and a thrown request.
- `.superpowers/sdd/2026-08-08-upload-torrent-file/task-4-report.md` — this report.

## Commands and output summaries

- `npx vitest run src/web/api.test.ts` — 8 tests passed.
- `npm run typecheck` — `tsc --noEmit` exited 0.
- `npm test` — 48 test files and 369 tests passed.
- `git diff --check` — no whitespace errors.

## Concerns

None. No unrelated files were modified.
