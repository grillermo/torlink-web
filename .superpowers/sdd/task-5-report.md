# Task 5 report: downloaded-torrent detail component

## Status

Complete. Added the focused downloaded-torrent detail component, its behavior tests, and non-truncating responsive styles. No Task 6 files were changed.

## TDD evidence

### RED

The brief's literal command was attempted first:

```text
rtk npx vitest run src/web/components/DownloadedTorrentDetail.test.tsx
```

In this environment `rtk npx` incorrectly routed to `npm run vitest`, which exited 1 with `npm error Missing script: "vitest"` before Vitest started. Per the task instruction for direct npx use, the valid RED was then run through the pass-through wrapper:

```text
rtk proxy npx vitest run src/web/components/DownloadedTorrentDetail.test.tsx
```

Result: exit 1, 1 failed suite, 0 tests collected. The expected failure was:

```text
Failed to resolve import "./DownloadedTorrentDetail" from
"src/web/components/DownloadedTorrentDetail.test.tsx". Does the file exist?
```

This demonstrated that the test preceded production implementation and failed because the requested component did not exist.

### GREEN

After the minimal component and styles were added:

```text
rtk proxy npx vitest run src/web/components/DownloadedTorrentDetail.test.tsx
```

Result: exit 0, 1 test file passed, 8 tests passed.

The focused tests cover:

- complete metadata, description, base folder, exact root, and every file path;
- matching live seed status, upload speed, uploaded bytes, and peers;
- not-found copy and Back action;
- the exact approved missing-description and legacy-path messages;
- exact history-item identity for Download again and Remove;
- successful Remove not navigating after its promise resolves;
- failed Remove leaving the content mounted after its promise resolves;
- Back and unmodified Escape navigating, with Ctrl/Alt/Meta Escape ignored.

## Verification evidence

Fresh final verification was run after the last test/refactor edits:

```text
rtk proxy npx vitest run src/web/components/DownloadedTorrentDetail.test.tsx
```

Result: 1 test file passed, 8 tests passed.

```text
rtk npm run typecheck
```

Result: exit 0 (`tsc --noEmit`).

```text
rtk npm test
```

Result: exit 0, 47 test files passed, 324 tests passed.

```text
rtk git diff --check
```

Result: exit 0 with no whitespace errors.

## Files

- Created `src/web/components/DownloadedTorrentDetail.tsx`.
- Created `src/web/components/DownloadedTorrentDetail.test.tsx`.
- Modified `src/web/theme.css`.

## Implementation notes

- The component is callback-driven and does not access the store or own route navigation.
- Remove deliberately calls `void onRemove(item)` and ignores the boolean result; Task 6/App owns outcome-driven navigation.
- Plain Escape uses the existing `isPlainShortcut` helper and the prescribed window-listener cleanup.
- Legacy records show the saved base folder, but never infer root/file paths; both missing exact path locations use `Unavailable for downloads completed before path tracking`.
- Long description, magnet, root, and file paths wrap without truncation; detail rows collapse to one column at 700px.

## Self-review

- Checked every Task 5 rendering, legacy, action, keyboard, and styling requirement against the brief.
- Confirmed the item-undefined branch still registers and cleans up Escape handling.
- Confirmed zero-valued seeders, file counts, upload values, and peers remain distinguishable from `unknown`.
- Confirmed every stored file path is rendered in original order and duplicate path values receive stable unique React keys.
- Confirmed no production code was added before the expected missing-module RED.
- Confirmed no edits to `Downloads.tsx`, `Downloads.test.tsx`, `store.ts`, `App.tsx`, or `App.test.tsx`.

## Concern

No product-code concern. The only tooling wrinkle is that `rtk npx` misroutes in this checkout, so the required pass-through form `rtk proxy npx` was used for direct Vitest invocations.

---

## Review-fix addendum

### TDD evidence

Three focused regressions were added to `DownloadedTorrentDetail.test.tsx` before changing production code:

- the component Back handler must ignore Shift+Escape as well as Ctrl/Alt/Meta Escape;
- a 400-character unbroken torrent name must have header CSS that can shrink and wrap within the Panel;
- the header itself must render `Movieseeding` for the matching fixture, proving the header status is exactly `seed?.status ?? "completed"` and not the later live-status row or a parenthesized value.

The initial focused RED command was:

```text
rtk proxy npx vitest run src/web/components/DownloadedTorrentDetail.test.tsx
```

Result: exit 1, 3 failures of 10 tests. The failures were the expected root causes: Back was called three times after Shift+Escape, the header rendered `Movie(seeding)` instead of `Movieseeding`, and `.download-detail-header` had no `min-width: 0` wrapping rule.

The minimal GREEN changes were local: the Escape handler additionally rejects `event.shiftKey`; the header renders `{seed?.status ?? "completed"}`; and header CSS supplies shrink/wrap handling without changing the shared `isPlainShortcut` behavior used by global shortcuts.

### Verification evidence

```text
rtk proxy npx vitest run src/web/components/DownloadedTorrentDetail.test.tsx
```

Result: exit 0, 1 test file passed, 10 tests passed.

```text
rtk npm run typecheck
```

Result: exit 0 (`tsc --noEmit`).

```text
rtk npm test
```

Result: exit 0, 47 test files passed, 326 tests passed.

```text
rtk git diff --check
```

Result: exit 0, with no whitespace errors.
