# Final whole-branch review fix report

## Status

Implemented all three review findings without changing unrelated behavior:

- Plain Enter on a focused recent-download row now opens the detail exactly once.
- Modified Enter, including `Shift+Enter`, does not open a completed row.
- A successful pending history removal closes details only when that same item detail route is still active; a newer route is preserved.

## Root-cause analysis

The recent-download row is a native button and Downloads also installs a window-level keydown listener. When the selected row button had focus, plain Enter called `onOpenHistory` from the window listener and then performed the button's uncancelled native click, calling it a second time. The shortcut predicate intentionally permits Shift because shifted character shortcuts such as `?` depend on it, so completed-row Enter needed its own no-Shift guard rather than changing global shortcut semantics.

The async removal callback captured `closeDownloadDetail` when removal began. After the user navigated elsewhere, a successful resolution still invoked that stale close operation and navigated back to `/downloads`. The callback needed to compare against live route state at resolution time.

## TDD evidence

### Focused recent-row Enter RED

```text
rtk npm test -- src/web/components/Downloads.test.tsx -t 'focused completed row'
```

Result: exit 1; 2 failed, 9 skipped. Plain Enter expected exactly one `onOpenHistory` call but received 2. `Shift+Enter` expected no calls but received 2.

### Deferred removal RED

The first test run exposed an ambiguous `Seeding` role query (sidebar and tab controls), so the test selector was narrowed to the sidebar button before evaluating product behavior. No production code had changed.

```text
rtk npm test -- src/web/App.test.tsx -t 'keeps a newer route after successful history removal finishes'
```

Result: exit 1; 1 failed, 37 skipped. After navigating to `/seeding` and resolving the successful removal, the route was `/downloads` instead of the expected `/seeding`.

### Focused GREEN

```text
rtk npm test -- src/web/components/Downloads.test.tsx -t 'focused completed row'
```

Result: exit 0; 1 file passed; 2 passed, 9 skipped.

```text
rtk npm test -- src/web/App.test.tsx -t 'successful history removal'
```

Result: exit 0; 1 file passed; 2 passed, 36 skipped. This covers both closing the still-active matching detail and preserving a newer route.

```text
rtk npm test -- src/web/components/Downloads.test.tsx src/web/App.test.tsx
```

Result: exit 0; 2 files passed; 49 tests passed.

## Implementation

- `src/web/components/Downloads.tsx`
  - Lets a focused recent-row button own Enter handling so the correct focused item is used even if it was not the current cursor item.
  - Cancels native Enter activation, invokes select/open once only for Enter with no modifiers, and ignores modified Enter.
  - Keeps window-level Enter navigation for the selected recent item when focus is elsewhere, now canceling its default and excluding Shift.
- `src/web/components/Downloads.test.tsx`
  - Simulates both keydown routing and the browser's native button default.
  - Asserts an exact single call for focused plain Enter and no call for focused `Shift+Enter`.
- `src/web/App.tsx`
  - Tracks the active download-detail id in a live ref and checks it after removal resolves before closing details.
- `src/web/App.test.tsx`
  - Starts a deferred removal, navigates from `/downloads/abc` to `/seeding`, resolves success, and asserts `/seeding` remains active.

## Final verification

```text
rtk npm run typecheck
```

Result: exit 0; `tsc --noEmit` completed with no errors.

```text
rtk npm test
```

Result: exit 0; 47 test files passed; 339 tests passed.

```text
rtk npm run build
```

Result: exit 0; tsup built `dist/index.js`, Vite transformed 137 modules and completed the production web build, and postbuild wrote `dist/cli.cjs`.

```text
rtk git diff --check
```

Result: exit 0; no whitespace errors.

## Concerns

No known functional concerns. The focused-row tests explicitly model browser default button activation because jsdom does not synthesize the native click from `fireEvent.keyDown`; this makes the double-navigation regression deterministic while testing the real cancellation contract.
