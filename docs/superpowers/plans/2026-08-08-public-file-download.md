# Public File Downloads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve each tracked file from a completed torrent through a public download URL built from `HOST=torlink.chiq.me` and expose those links in the completed-torrent detail view.

**Architecture:** Load `.env` with Node's built-in environment loader at startup. Pass a normalized public base URL through the existing SSE `AppState`, add one guarded HTTP endpoint keyed by history ID and file index, and render normal browser download anchors for each tracked file. The server remains bound to `127.0.0.1`; external DNS/proxy/tunnel routing is deployment responsibility.

**Tech Stack:** Node.js `node:http` and `node:fs`, TypeScript, React, Vitest, Testing Library, existing SSE state and persisted `HistoryItem.filePaths`.

## Global Constraints

- Use `HOST=torlink.chiq.me` in the repository `.env` file.
- Use Node's built-in `process.loadEnvFile()`; do not add `dotenv`.
- Serve every multi-file torrent file individually; never create ZIP files or temporary archives.
- Only persisted history file paths are addressable; never accept a filesystem path from a request.
- Keep the current server bind address unchanged.
- Preserve compatibility with existing test fixtures by making the new app-state host field optional on the client type.
- Write the failing test before production code for each behavior.

## File Map

- Create: `.env` — repository host setting.
- Create: `src/config/env.ts` — `.env` loading and public base URL normalization.
- Test: `src/config/env.test.ts` — environment loading and URL normalization.
- Modify: `src/index.ts` — load `.env`, pass the public base URL to the server, and print the public app URL.
- Modify: `src/server/state.ts` — carry the public base URL in live state.
- Modify: `src/server/http.ts` — add safe per-file streaming and include the base URL in SSE snapshots.
- Test: `src/server/http.test.ts` — endpoint success, headers, content, and rejection cases.
- Modify: `src/web/routes.ts` — construct encoded file-download paths/URLs.
- Test: `src/web/routes.test.ts` — URL encoding and base URL joining.
- Modify: `src/web/App.tsx` — pass the public base URL into the detail component.
- Modify: `src/web/components/DownloadedTorrentDetail.tsx` — render one anchor per tracked file.
- Test: `src/web/components/DownloadedTorrentDetail.test.tsx` — single-file, multi-file, and unavailable link rendering.

---

### Task 1: Load and normalize the public host

**Files:**
- Create: `.env`
- Create: `src/config/env.ts`
- Test: `src/config/env.test.ts`
- Modify: `src/index.ts:1-20`

**Interfaces:**
- Produces `loadEnvironment(filePath?: string): void` and `publicBaseUrl(host?: string): string`.
- `publicBaseUrl("torlink.chiq.me")` returns `"https://torlink.chiq.me"`.
- `publicBaseUrl("http://localhost:5173/")` returns `"http://localhost:5173"`.
- A blank or missing host returns `"https://localhost"`.

- [ ] **Step 1: Write the failing tests**

Add `src/config/env.test.ts`:

```ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadEnvironment, publicBaseUrl } from "./env";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  delete process.env.TORLINK_TEST_HOST;
});

describe("public host", () => {
  it("normalizes a hostname to HTTPS", () => {
    expect(publicBaseUrl("torlink.chiq.me")).toBe("https://torlink.chiq.me");
  });

  it("preserves an explicit scheme and removes trailing slashes", () => {
    expect(publicBaseUrl("http://localhost:5173/")).toBe("http://localhost:5173");
  });

  it("loads HOST from a dotenv file without a dependency", () => {
    const dir = mkdtempSync(join(tmpdir(), "torlink-env-"));
    dirs.push(dir);
    const file = join(dir, ".env");
    writeFileSync(file, "TORLINK_TEST_HOST=files.example.test\n");
    loadEnvironment(file);
    expect(process.env.TORLINK_TEST_HOST).toBe("files.example.test");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/config/env.test.ts`

Expected: FAIL because `./env` and its exported functions do not exist.

- [ ] **Step 3: Write the minimal implementation**

Add `src/config/env.ts`:

```ts
export function loadEnvironment(filePath = ".env"): void {
  try {
    process.loadEnvFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function publicBaseUrl(host = process.env.HOST): string {
  const value = host?.trim().replace(/\/+$/, "");
  if (!value) return "https://localhost";
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}
```

Add `.env`:

```env
HOST=torlink.chiq.me
```

Import `loadEnvironment` in `src/index.ts` and call `loadEnvironment()` before
CLI startup and `Core.boot()`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/config/env.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```sh
git add .env src/config/env.ts src/config/env.test.ts src/index.ts
git commit -m "feat: load public download host"
```

### Task 2: Serve a recorded file by torrent ID and index

**Files:**
- Modify: `src/server/state.ts:5-20`
- Modify: `src/server/http.ts:1-20,155-205,430-480`
- Test: `src/server/http.test.ts`

**Interfaces:**
- `AppState.publicBaseUrl?: string` carries the normalized base URL over SSE.
- `snapshot(queue, config, publicBaseUrl?: string): AppState` includes the field when supplied.
- `createTorlinkServer({ core, webRoot, publicBaseUrl? })` serves `GET /download/:id/:index`.

- [ ] **Step 1: Write the failing HTTP tests**

In `src/server/http.test.ts`, add a test fixture helper that writes a regular
file and a directory under a temporary history download folder, restores one
history record with those paths, and requests:

```ts
const res = await fetch(`${base}/download/public-id/0`);
expect(res.status).toBe(200);
expect(res.headers.get("content-disposition")).toContain("attachment");
expect(res.headers.get("content-disposition")).toContain("movie.mkv");
expect(await res.text()).toBe("movie bytes");
```

Add assertions that `/download/public-id/1` serves the second file, and that
unknown IDs, `-1`, non-numeric indexes, missing history paths, and a directory
return 404. Also assert the SSE state contains the configured public base URL.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/server/http.test.ts`

Expected: FAIL because the endpoint is currently 404 and `AppState` does not
carry the public URL.

- [ ] **Step 3: Write the minimal implementation**

In `src/server/state.ts`, add optional `publicBaseUrl` and include it in
`snapshot` when passed.

In `src/server/http.ts`, import `basename`, `extname`, and `statSync`/`createReadStream`
from the existing Node modules as needed. Add a helper with this behavior:

```ts
function serveDownload(res: ServerResponse, filePath: string): void {
  let stat;
  try {
    stat = statSync(filePath);
    if (!stat.isFile()) throw new Error("not a file");
  } catch {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  const stream = createReadStream(filePath);
  stream.once("error", () => {
    if (!res.headersSent) sendJson(res, 404, { error: "not found" });
    else res.destroy();
  });
  stream.once("open", () => {
    res.writeHead(200, {
      "content-type": MIME[extname(filePath)] ?? "application/octet-stream",
      "content-length": String(stat.size),
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(filePath))}`,
    });
    stream.pipe(res);
  });
}
```

Before the static/API fallthrough, match `^/download/([^/]+)/([0-9]+)$`, decode
the ID with `decodeActionId`, find the history item, select
`historyItem.filePaths?.[Number(index)]`, and call `serveDownload` only when a
recorded path exists. Pass `opts.publicBaseUrl` to every SSE `snapshot` call.

Extend `TorlinkServerOptions` with `publicBaseUrl?: string` and default it with
`publicBaseUrl()` from `src/config/env.ts` so existing test setup remains valid.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/server/http.test.ts src/server/state.test.ts`

Expected: PASS, including the existing HTTP and snapshot tests.

- [ ] **Step 5: Commit**

```sh
git add src/server/state.ts src/server/http.ts src/server/http.test.ts
git commit -m "feat: serve completed torrent files"
```

### Task 3: Render per-file device-download links

**Files:**
- Modify: `src/web/routes.ts:60-75`
- Test: `src/web/routes.test.ts`
- Modify: `src/web/App.tsx:450-465`
- Modify: `src/web/components/DownloadedTorrentDetail.tsx:1-110`
- Test: `src/web/components/DownloadedTorrentDetail.test.tsx`

**Interfaces:**
- `downloadFilePath(id: string, index: number): string` returns an encoded relative path.
- `downloadFileUrl(baseUrl: string, id: string, index: number): string` joins the normalized base URL and relative path.
- `DownloadedTorrentDetail` accepts optional `publicBaseUrl?: string` and falls back to `https://localhost`.

- [ ] **Step 1: Write the failing route and component tests**

In `src/web/routes.test.ts`, add:

```ts
it("encodes torrent IDs in public file URLs", () => {
  expect(downloadFileUrl("https://torlink.chiq.me/", "a/b", 2))
    .toBe("https://torlink.chiq.me/download/a%2Fb/2");
});
```

In `DownloadedTorrentDetail.test.tsx`, give the history fixture two file paths
and render with `publicBaseUrl="https://torlink.chiq.me"`. Assert there are
two links named `download to this device`, with hrefs ending in `/0` and `/1`,
and assert a legacy record has no such link.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/web/routes.test.ts src/web/components/DownloadedTorrentDetail.test.tsx`

Expected: FAIL because the URL helpers and download anchors do not exist.

- [ ] **Step 3: Write the minimal implementation**

In `src/web/routes.ts`, add:

```ts
export function downloadFilePath(id: string, index: number): string {
  return `/download/${encodeURIComponent(id)}/${index}`;
}

export function downloadFileUrl(baseUrl: string, id: string, index: number): string {
  return `${baseUrl.replace(/\/+$/, "")}${downloadFilePath(id, index)}`;
}
```

In `App.tsx`, pass `publicBaseUrl={state.publicBaseUrl}` to
`DownloadedTorrentDetail`.

In `DownloadedTorrentDetail.tsx`, import `downloadFileUrl` and render each
tracked file as:

```tsx
<li className="download-detail-path" key={`${index}:${filePath}`}>
  <span>{filePath}</span>
  <a href={downloadFileUrl(publicBaseUrl ?? "https://localhost", item.id, index)}>
    download to this device
  </a>
</li>
```

Keep the existing unavailable copy when `filePaths` is absent. The anchor is a
normal link; do not fetch or assemble files in React.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/web/routes.test.ts src/web/components/DownloadedTorrentDetail.test.tsx src/web/App.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit**

```sh
git add src/web/routes.ts src/web/routes.test.ts src/web/App.tsx src/web/components/DownloadedTorrentDetail.tsx src/web/components/DownloadedTorrentDetail.test.tsx
git commit -m "feat: add device download links"
```

### Task 4: Wire startup URL and run the full verification

**Files:**
- Modify: `src/index.ts:40-75`

- [ ] **Step 1: Verify the existing focused tests cover the composed behavior**

Run `npx vitest run src/config/env.test.ts src/server/http.test.ts`.
These tests cover URL normalization, `.env` loading, the server option, and
the public download endpoint before startup wiring is changed.

- [ ] **Step 2: Wire the URL**

In `src/index.ts`:

```ts
loadEnvironment();
const baseUrl = publicBaseUrl();
const server = createTorlinkServer({ core, webRoot, publicBaseUrl: baseUrl });
const url = `${baseUrl}/`;
```

Keep `server.listen(port, "127.0.0.1", ...)` unchanged.

- [ ] **Step 3: Run all verification**

Run:

```sh
npx vitest run
npm run typecheck
npm run build
git diff --check
git status --short
```

Expected: all tests pass, TypeScript reports no errors, production build
completes, and only the intended feature files remain changed.

- [ ] **Step 5: Commit**

```sh
git add src/index.ts
git commit -m "feat: publish public download URLs"
```
