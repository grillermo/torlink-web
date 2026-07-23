# Task 6 report: completed-row navigation and action outcomes

## Status

Implemented and verified. Completed download rows now open route-owned detail pages by click or plain Enter, while `d` still redownloads and row actions remain isolated from navigation. App owns detail close behavior for Back, Escape, redownload, and successful removal; failed removal leaves the detail open and publishes the API error notice.

## TDD evidence

### Downloads RED

Command requested by the brief:

```text
rtk npx vitest run src/web/components/Downloads.test.tsx
```

In this environment RTK dispatched that as an npm script and exited 1 with `Missing script: "vitest"`, before Vitest ran. Per RTK guidance, the equivalent direct npx invocation was run through the proxy:

```text
rtk proxy npx vitest run src/web/components/Downloads.test.tsx
```

Result: exit 1; 1 failed, 8 passed. The expected new test failed because `onOpenHistory` had zero calls after clicking the recent row.

### Downloads GREEN

```text
rtk proxy npx vitest run src/web/components/Downloads.test.tsx
```

Result: exit 0; 1 file passed, 9 tests passed.

### App RED

```text
rtk proxy npx vitest run src/web/App.test.tsx
```

Result: exit 1; 7 failed, 30 passed. Failures covered absent detail rendering, completed-row route navigation, missing-item state, Back/Escape behavior, live seed statistics, and success/failure removal outcomes. The complete-payload redownload and `/downloads` last-route checks already passed through legacy list/section behavior and remained covered in the integrated suite.

### Focused GREEN

Initial focused run reached 65/66; the sole failure was test-selector ambiguity because `/Movie/` matched both the `Movie` history row and `Movies` sidebar button. The selector was narrowed to `.download-recent-row` without changing product behavior.

Final focused command:

```text
rtk proxy npx vitest run src/web/components/Downloads.test.tsx src/web/components/DownloadedTorrentDetail.test.tsx src/web/App.test.tsx src/web/routes.test.ts
```

Result: exit 0; 4 files passed, 66 tests passed.

## Final verification

```text
rtk npm run typecheck
```

Result: exit 0; `tsc --noEmit` clean.

```text
rtk npm test
```

Result: exit 0; 47 files passed, 336 tests passed.

```text
rtk git diff --check
```

Result: exit 0; no whitespace errors.

## Files changed

- `src/web/components/Downloads.tsx`
  - Added required `onOpenHistory(id)` port.
  - Recent-row click and plain Enter open details.
  - `d` retains full-payload redownload behavior.
  - List removal promises are intentionally ignored with `void`.
- `src/web/components/Downloads.test.tsx`
  - Added click/Enter navigation and row-action isolation coverage.
- `src/web/store.ts`
  - Changed `removeHistory` to return `Promise<ActionResponse>`.
- `src/web/App.tsx`
  - Resolves history/seed records by route id and renders `DownloadedTorrentDetail`.
  - Owns open/close and remove-after-success behavior.
  - Preserves description and all supported history fields in redownload payloads.
  - Captures Escape on detail routes and deliberately persists `/downloads` as last route.
- `src/web/App.test.tsx`
  - Added integrated route, navigation, seed-statistic, payload, action-outcome, Escape, not-found, and last-route coverage.
- `src/web/components/LogoTabTitle.test.tsx`
  - Updated Store fixture for the awaitable removal contract.
- `src/web/components/TouchActions.test.tsx`
  - Updated direct `Downloads` callers for the required navigation port.

## Self-review

- Confirmed active-row click/double-click behavior is unchanged.
- Confirmed recent row actions do not invoke detail navigation.
- Confirmed history lookup and seed lookup use exact route ids; missing records are not guessed.
- Confirmed failed removal stays on `/downloads/abc` and displays `remove failed`.
- Confirmed successful removal and redownload both return to `/downloads`.
- Confirmed detail Escape leaves the browser route at `/downloads`, avoiding the global pane-switch behavior.
- Confirmed the last-route effect continues to persist `sectionPath(section, query)`, not the detail URL.
- Confirmed no unrelated production files changed.

## Concerns

No known functional concerns. Two existing test files outside the brief's primary five-file list required fixture/caller-only edits so the new public interfaces typecheck; no behavior in those components changed.

## Review follow-up: keyboard isolation and detail timing

### RED

```text
rtk proxy npx vitest run src/web/components/Downloads.test.tsx
```

Result: exit 1; the new focused-row-action Enter regression failed exactly as intended: `onOpenHistory` was called with `recent` after Enter targeted the `download again` button.

### GREEN

The Downloads window shortcut handler now ignores events originating in `.row-actions`, while retaining row-level plain-Enter navigation. The regression test focuses both `download again` and `remove`, triggers Enter, and verifies neither action can open the completed-row detail.

The App Escape test now asserts the sidebar is not focused before or after closing the detail, proving the global handler did not move the content region to the sidebar. The successful-removal test uses a deferred action promise, asserts the detail and `/downloads/abc` remain visible while pending, then resolves the action and verifies navigation to `/downloads`.

Fresh verification:

```text
rtk proxy npx vitest run src/web/components/Downloads.test.tsx src/web/components/DownloadedTorrentDetail.test.tsx src/web/App.test.tsx src/web/routes.test.ts
```

Result: exit 0; 4 files passed, 66 tests passed.

```text
rtk npm run typecheck
```

Result: exit 0; `tsc --noEmit` clean.

```text
rtk npm test
```

Result: exit 0; 47 files passed, 336 tests passed.
