# iOS `.torrent` Picker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Let iOS Files select `.torrent` files from torlink's upload control.

**Architecture:** Remove the client-side `accept` filter from the existing hidden file input. Keep the existing server parser as the validation boundary, so arbitrary selections still fail safely without new upload code.

**Tech Stack:** React 19, TypeScript, Vitest, Testing Library.

## Global Constraints

- Only change the upload component and its focused test.
- Do not add dependencies or client-side torrent parsing.
- Preserve the existing server-side invalid-file response.

---

### Task 1: Remove the iOS-blocking picker filter

**Files:**
- Modify: `src/web/components/UploadTorrentButton.tsx:43-51`
- Test: `src/web/components/UploadTorrentButton.test.tsx`

**Interfaces:**
- Consumes: existing `UploadTorrentButton` behavior and `uploadTorrent(file)` API.
- Produces: a file input that does not restrict native picker selection.

- [ ] **Step 1: Write the failing test**

Add this test to `describe("UploadTorrentButton", ...)`:

```tsx
it("does not filter files in the native picker", () => {
  const view = renderButton();
  const input = view.container.querySelector("input[type=file]") as HTMLInputElement;

  expect(input).not.toHaveAttribute("accept");
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/web/components/UploadTorrentButton.test.tsx -t "does not filter files"`

Expected: FAIL because the current input has `accept=".torrent,application/x-bittorrent"`.

- [ ] **Step 3: Write the minimal implementation**

Delete only this JSX attribute from `UploadTorrentButton.tsx`:

```tsx
accept=".torrent,application/x-bittorrent"
```

- [ ] **Step 4: Run the focused and full checks**

Run: `npx vitest run src/web/components/UploadTorrentButton.test.tsx`

Expected: 5 tests pass.

Run: `npm run typecheck`

Expected: exit 0 with no TypeScript errors.

- [ ] **Step 5: Review the diff**

Run: `git diff --check && git diff -- src/web/components/UploadTorrentButton.tsx src/web/components/UploadTorrentButton.test.tsx`

Expected: only the new regression assertion and removal of the `accept` attribute.
