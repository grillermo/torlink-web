# Public File Downloads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve each tracked file from a completed torrent through a public download URL built from `HOST=torlink.chiq.me` and expose those links in the completed-torrent detail view.

**Architecture:** Load `.env` once at process startup and normalize `HOST` into a public base URL. Pass that optional URL through the existing SSE `AppState`, reserve `/download` before the SPA fallback, and stream only paths already persisted on matching history records. Keep the existing `127.0.0.1:<actual-port>` URL for logging and browser opening; the public base URL is only for generated download links.

**Tech Stack:** Node.js `node:http` and `node:fs`, TypeScript, React, Vitest, Testing Library, existing SSE state and persisted `HistoryItem.filePaths`.

## Global Constraints

- Use `HOST=torlink.chiq.me` in the repository `.env` file.
- Use Node's built-in `process.loadEnvFile()`; do not add `dotenv`.
- Serve every multi-file torrent file individually; never create ZIP files or temporary archives.
- Only persisted history file paths are addressable; never accept a filesystem path from a request.
- Keep the current server bind address and local startup URL behavior unchanged.
- Keep `TorlinkServerOptions.publicBaseUrl` and `AppState.publicBaseUrl` optional; only startup reads environment configuration.
- Preserve compatibility with existing test fixtures by making the new component and app-state fields optional.
- Write the failing test before production code for each behavior.

## File Map

- Create: `.env` — repository host setting.
- Create: `src/config/env.ts` — `.env` loading and public base URL normalization.
- Test: `src/config/env.test.ts` — actual `HOST` loading, fallback, and URL normalization.
- Modify: `src/server/state.ts` — carry an optional public base URL in live state.
- Modify: `src/server/http.ts` — reserve and validate `/download`, stream recorded files, and include the optional base URL in SSE snapshots.
- Test: `src/server/http.test.ts` — single-file, multi-file, headers, content, SSE state, and every rejection case.
- Modify: `src/web/routes.ts` — construct encoded file-download paths and absolute URLs.
- Test: `src/web/routes.test.ts` — URL encoding and base URL joining.
- Modify: `src/web/App.tsx` — pass the optional public base URL into the detail component.
- Modify: `src/web/components/DownloadedTorrentDetail.tsx` — render one normal anchor per tracked file.
- Test: `src/web/components/DownloadedTorrentDetail.test.tsx` — single-file, multi-file, legacy, and empty-path rendering.
- Modify: `src/cli/startup.ts` — expose the existing local startup URL construction as a one-line helper.
- Test: `src/cli/startup.test.ts` — lock the loopback host and actual port into the startup URL.
- Modify: `src/index.ts` — load `.env` once, pass the public base URL to the server, and retain the local URL for logging/browser opening.

---

### Task 1: Load and normalize the public host

**Files:**
- Create: `.env`
- Create: `src/config/env.ts`
- Test: `src/config/env.test.ts`

**Interfaces:**
- Produces `loadEnvironment(filePath?: string): void`.
- Produces `publicBaseUrl(host?: string): string`.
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
const originalHost = process.env.HOST;

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (originalHost === undefined) delete process.env.HOST;
  else process.env.HOST = originalHost;
});

describe("public host", () => {
  it("normalizes a hostname to HTTPS", () => {
    expect(publicBaseUrl("torlink.chiq.me")).toBe("https://torlink.chiq.me");
  });

  it("preserves an explicit scheme and removes trailing slashes", () => {
    expect(publicBaseUrl("http://localhost:5173/")).toBe("http://localhost:5173");
  });

  it.each(["", "   "])("falls back to localhost for blank host %j", (host) => {
    expect(publicBaseUrl(host)).toBe("https://localhost");
  });

  it("falls back to localhost when HOST is missing", () => {
    delete process.env.HOST;
    expect(publicBaseUrl()).toBe("https://localhost");
  });

  it("loads HOST and uses it when no argument is supplied", () => {
    const dir = mkdtempSync(join(tmpdir(), "torlink-env-"));
    dirs.push(dir);
    const file = join(dir, ".env");
    writeFileSync(file, "HOST=files.example.test\n");
    delete process.env.HOST;

    loadEnvironment(file);

    expect(process.env.HOST).toBe("files.example.test");
    expect(publicBaseUrl()).toBe("https://files.example.test");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/config/env.test.ts`

Expected: FAIL because `./env` and its exports do not exist.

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

Do not import this module from the HTTP server. Task 4 makes `src/index.ts` the single environment-loading boundary.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/config/env.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```sh
git add .env src/config/env.ts src/config/env.test.ts
git commit -m "feat: load public download host"
```

### Task 2: Serve recorded files and reject every malformed download route

**Files:**
- Modify: `src/server/state.ts`
- Modify: `src/server/http.ts`
- Test: `src/server/http.test.ts`

**Interfaces:**
- `AppState.publicBaseUrl?: string` carries the normalized base URL over SSE.
- `snapshot(queue, config, publicBaseUrl?: string): AppState` includes the field only when supplied.
- `TorlinkServerOptions.publicBaseUrl?: string` receives configuration from startup; it never reads `process.env`.
- `GET /download/:id/:index` accepts one decoded ID and one canonical non-negative safe-integer index.
- Every request under `/download` that does not match that shape returns `404` before static SPA routing.

- [ ] **Step 1: Make the HTTP test harness accept the public URL**

In `src/server/http.test.ts`, replace `start()` with:

```ts
async function start(options: { publicBaseUrl?: string } = {}): Promise<Ctx> {
  const core = await Core.boot();
  const webRoot = mkdtempSync(join(tmpdir(), "torlink-web-"));
  writeFileSync(join(webRoot, "index.html"), "<p>torlink</p>");
  const ctx: Partial<Ctx> = { core, webRoot };
  const server = createTorlinkServer({ core, webRoot, ...options });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  ctx.base = `http://127.0.0.1:${addr.port}`;
  ctx.server = server;
  ctxs.push(ctx as Ctx);
  return ctx as Ctx;
}
```

Also add `mkdirSync` to the existing `node:fs` import.

- [ ] **Step 2: Write failing valid-download and SSE tests**

Inside `describe("torlink http server", ...)`, add:

```ts
it("serves one recorded file with attachment headers", async () => {
  const { base, core, webRoot } = await start();
  const file = join(webRoot, "movie.mkv");
  writeFileSync(file, "movie bytes");
  core.queue.restoreHistory([{
    id: "single-id",
    name: "Movie",
    sizeBytes: 11,
    magnet: "magnet:?xt=urn:btih:single-id",
    dir: webRoot,
    filePaths: [file],
    completedAt: 1,
  }]);

  const res = await fetch(`${base}/download/single-id/0`);

  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/octet-stream");
  expect(res.headers.get("content-length")).toBe("11");
  expect(res.headers.get("content-disposition"))
    .toBe("attachment; filename*=UTF-8''movie.mkv");
  expect(await res.text()).toBe("movie bytes");
});

it("serves each recorded file in a multi-file torrent by index", async () => {
  const { base, core, webRoot } = await start();
  const first = join(webRoot, "episode-1.mkv");
  const second = join(webRoot, "episode-2.mkv");
  writeFileSync(first, "first");
  writeFileSync(second, "second");
  core.queue.restoreHistory([{
    id: "multi/id",
    name: "Series",
    sizeBytes: 11,
    magnet: "magnet:?xt=urn:btih:multi-id",
    dir: webRoot,
    filePaths: [first, second],
    completedAt: 1,
  }]);

  expect(await (await fetch(`${base}/download/multi%2Fid/0`)).text()).toBe("first");
  expect(await (await fetch(`${base}/download/multi%2Fid/1`)).text()).toBe("second");
});

it("includes the configured public base URL in SSE state", async () => {
  const { base } = await start({ publicBaseUrl: "https://files.example.test" });
  const stream = await openEventStream(base);

  expect(await stream.next()).toMatchObject({
    event: "state",
    data: { publicBaseUrl: "https://files.example.test" },
  });
});
```

- [ ] **Step 3: Write the failing rejection test**

Add this test beside the valid-download tests:

```ts
it("returns 404 for every invalid or unavailable download target", async () => {
  const { base, core, webRoot } = await start();
  const directory = join(webRoot, "directory");
  const present = join(webRoot, "present.mkv");
  mkdirSync(directory);
  writeFileSync(present, "present");
  core.queue.restoreHistory([
    {
      id: "present-id",
      name: "Present",
      sizeBytes: 7,
      magnet: "magnet:?xt=urn:btih:present-id",
      dir: webRoot,
      filePaths: [present],
      completedAt: 1,
    },
    {
      id: "legacy-id",
      name: "Legacy",
      sizeBytes: 1,
      magnet: "magnet:?xt=urn:btih:legacy-id",
      dir: webRoot,
      completedAt: 1,
    },
    {
      id: "empty-id",
      name: "Empty",
      sizeBytes: 1,
      magnet: "magnet:?xt=urn:btih:empty-id",
      dir: webRoot,
      filePaths: [],
      completedAt: 1,
    },
    {
      id: "missing-id",
      name: "Missing",
      sizeBytes: 1,
      magnet: "magnet:?xt=urn:btih:missing-id",
      dir: webRoot,
      filePaths: [join(webRoot, "gone.mkv")],
      completedAt: 1,
    },
    {
      id: "directory-id",
      name: "Directory",
      sizeBytes: 1,
      magnet: "magnet:?xt=urn:btih:directory-id",
      dir: webRoot,
      filePaths: [directory],
      completedAt: 1,
    },
  ]);

  const paths = [
    "/download",
    "/download/",
    "/download/%/0",
    "/download/unknown-id/0",
    "/download/legacy-id/0",
    "/download/empty-id/0",
    "/download/missing-id/0",
    "/download/directory-id/0",
    "/download/present-id/1",
    "/download/legacy-id/-1",
    "/download/legacy-id/nope",
    "/download/legacy-id/1.5",
    "/download/legacy-id/1/extra",
    "/download/legacy-id/9007199254740992",
  ];

  for (const path of paths) {
    const res = await fetch(`${base}${path}`);
    expect(res.status, path).toBe(404);
    expect(res.headers.get("content-type"), path).toBe("application/json");
  }
});
```

- [ ] **Step 4: Run the tests to verify they fail**

Run: `npx vitest run src/server/http.test.ts`

Expected: FAIL because `/download` is still handled by the SPA and state has no public URL.

- [ ] **Step 5: Add the optional app-state field**

In `src/server/state.ts`, change the interface and snapshot function to:

```ts
export interface AppState {
  queue: QueueItem[];
  seeds: SeedItem[];
  history: HistoryItem[];
  config: Config;
  publicBaseUrl?: string;
}

export function snapshot(
  queue: DownloadQueue,
  config: Config,
  publicBaseUrl?: string,
): AppState {
  return {
    queue: queue.getItems(),
    seeds: queue.getSeeds(),
    history: queue.getHistory(),
    config,
    ...(publicBaseUrl ? { publicBaseUrl } : {}),
  };
}
```

- [ ] **Step 6: Add guarded file streaming**

In `src/server/http.ts`:

- Add `basename` to the existing `node:path` import.
- Add `publicBaseUrl?: string` to `TorlinkServerOptions` without a default and without importing `src/config/env.ts`.
- Add this helper beside `serveStatic`:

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

At the start of `handle`, immediately after `pathname` is read and before the existing non-API/static branch, add:

```ts
if (pathname === "/download" || pathname.startsWith("/download/")) {
  const match = /^\/download\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (req.method !== "GET" || !match) {
    sendJson(res, 404, { error: "not found" });
    return;
  }

  const id = decodeActionId(match[1]!);
  const rawIndex = match[2]!;
  const index = Number(rawIndex);
  if (id === undefined || !/^(0|[1-9]\d*)$/.test(rawIndex) || !Number.isSafeInteger(index)) {
    sendJson(res, 404, { error: "not found" });
    return;
  }

  const item = opts.core.queue.getHistory().find((candidate) => candidate.id === id);
  const filePath = item?.filePaths?.[index];
  if (!filePath) {
    sendJson(res, 404, { error: "not found" });
    return;
  }

  serveDownload(res, filePath);
  return;
}
```

Pass `opts.publicBaseUrl` as the third argument to both existing `snapshot(...)` calls in the SSE handler.

- [ ] **Step 7: Run the focused server and state tests**

Run: `npx vitest run src/server/http.test.ts src/server/state.test.ts`

Expected: PASS, including malformed routes returning JSON `404` instead of SPA HTML.

- [ ] **Step 8: Commit**

```sh
git add src/server/state.ts src/server/http.ts src/server/http.test.ts
git commit -m "feat: serve completed torrent files"
```

### Task 3: Render per-file device-download links

**Files:**
- Modify: `src/web/routes.ts`
- Test: `src/web/routes.test.ts`
- Modify: `src/web/App.tsx`
- Modify: `src/web/components/DownloadedTorrentDetail.tsx`
- Test: `src/web/components/DownloadedTorrentDetail.test.tsx`

**Interfaces:**
- `downloadFilePath(id: string, index: number): string` returns an encoded relative path.
- `downloadFileUrl(baseUrl: string, id: string, index: number): string` joins the normalized base URL and relative path.
- `DownloadedTorrentDetail.publicBaseUrl?: string` falls back to `https://localhost`.

- [ ] **Step 1: Write the failing route test**

Add `downloadFilePath` and `downloadFileUrl` to the import in `src/web/routes.test.ts`, then add:

```ts
it("builds encoded public file URLs", () => {
  expect(downloadFilePath("a/b", 2)).toBe("/download/a%2Fb/2");
  expect(downloadFileUrl("https://torlink.chiq.me/", "a/b", 2))
    .toBe("https://torlink.chiq.me/download/a%2Fb/2");
});
```

- [ ] **Step 2: Write failing single-file, multi-file, and unavailable component tests**

In the `renderDetail` override type in `DownloadedTorrentDetail.test.tsx`, add:

```ts
publicBaseUrl?: string;
```

Pass it through in the rendered component:

```tsx
publicBaseUrl={overrides.publicBaseUrl}
```

Then add:

```ts
it("renders one public link for a single-file torrent", () => {
  const single = { ...item, filePaths: ["/downloads/Movie.mkv"] };
  const view = renderDetail({
    item: single,
    publicBaseUrl: "https://torlink.chiq.me",
  });

  const links = view.getAllByRole("link", { name: "download to this device" });
  expect(links).toHaveLength(1);
  expect(links[0]!.getAttribute("href"))
    .toBe("https://torlink.chiq.me/download/abc/0");
});

it("renders one public link beside every multi-file path", () => {
  const view = renderDetail({ publicBaseUrl: "https://torlink.chiq.me" });

  const links = view.getAllByRole("link", { name: "download to this device" });
  expect(links).toHaveLength(2);
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "https://torlink.chiq.me/download/abc/0",
    "https://torlink.chiq.me/download/abc/1",
  ]);
});

it.each([
  ["legacy", { ...item, filePaths: undefined }],
  ["empty", { ...item, filePaths: [] }],
])("renders no public link for %s paths", (_label, unavailable) => {
  const view = renderDetail({
    item: unavailable,
    publicBaseUrl: "https://torlink.chiq.me",
  });

  expect(view.queryByRole("link", { name: "download to this device" })).toBeNull();
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run src/web/routes.test.ts src/web/components/DownloadedTorrentDetail.test.tsx`

Expected: FAIL because the URL helpers, prop, and download anchors do not exist.

- [ ] **Step 4: Add the minimal route helpers**

In `src/web/routes.ts`, add:

```ts
export function downloadFilePath(id: string, index: number): string {
  return `/download/${encodeURIComponent(id)}/${encodeURIComponent(String(index))}`;
}

export function downloadFileUrl(baseUrl: string, id: string, index: number): string {
  return `${baseUrl.replace(/\/+$/, "")}${downloadFilePath(id, index)}`;
}
```

- [ ] **Step 5: Render normal download anchors**

In `App.tsx`, pass the state field to the existing detail component:

```tsx
publicBaseUrl={state.publicBaseUrl}
```

In `DownloadedTorrentDetail.tsx`:

- Add `publicBaseUrl?: string` to `DownloadedTorrentDetailProps`.
- Destructure `publicBaseUrl` in the component parameters.
- Import `downloadFileUrl` from `../routes`.
- Replace the existing mapped file `<li>` with:

```tsx
<li className="download-detail-path" key={`${index}:${filePath}`}>
  <span>{filePath}</span>{" "}
  <a href={downloadFileUrl(publicBaseUrl ?? "https://localhost", item.id, index)}>
    download to this device
  </a>
</li>
```

Keep the existing unavailable copy when `filePaths` is absent. An empty `filePaths` array renders no links. Do not add fetch logic, archive generation, or new CSS.

- [ ] **Step 6: Run the focused UI tests**

Run: `npx vitest run src/web/routes.test.ts src/web/components/DownloadedTorrentDetail.test.tsx src/web/App.test.tsx`

Expected: PASS.

- [ ] **Step 7: Commit**

```sh
git add src/web/routes.ts src/web/routes.test.ts src/web/App.tsx src/web/components/DownloadedTorrentDetail.tsx src/web/components/DownloadedTorrentDetail.test.tsx
git commit -m "feat: add device download links"
```

### Task 4: Wire public configuration without changing local startup behavior

**Files:**
- Modify: `src/cli/startup.ts`
- Test: `src/cli/startup.test.ts`
- Modify: `src/index.ts`

**Interfaces:**
- `localAppUrl(port: number): string` returns `http://127.0.0.1:<port>/`.
- `src/index.ts` loads `.env` exactly once.
- `createTorlinkServer` receives `publicBaseUrl` from startup.
- Console output and `openBrowser` continue using the actual locally bound port.

- [ ] **Step 1: Write the failing local startup URL test**

Add `localAppUrl` to the import in `src/cli/startup.test.ts`, then add:

```ts
describe("localAppUrl", () => {
  it("uses loopback and the actual bound port", () => {
    expect(localAppUrl(43210)).toBe("http://127.0.0.1:43210/");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/cli/startup.test.ts`

Expected: FAIL because `localAppUrl` does not exist.

- [ ] **Step 3: Extract the existing one-line local URL behavior**

Add to `src/cli/startup.ts`:

```ts
export function localAppUrl(port: number): string {
  return `http://127.0.0.1:${port}/`;
}
```

- [ ] **Step 4: Wire environment and keep local/public URLs separate**

In `src/index.ts`:

1. Import `loadEnvironment` and `publicBaseUrl` from `./config/env`.
2. Import `localAppUrl` with the existing startup imports.
3. Call `loadEnvironment()` once after imports and before `parseCliArgs(...)`.
4. Immediately before server creation, compute and pass the public URL:

```ts
const downloadBaseUrl = publicBaseUrl();
const server = createTorlinkServer({ core, webRoot, publicBaseUrl: downloadBaseUrl });
```

5. Keep the existing address/actual-port calculation after `listen`, and replace only its local URL template with:

```ts
const url = localAppUrl(actual);
```

Continue passing this local `url` to both `console.log` and `openBrowser`. Do not log or open `downloadBaseUrl`.

- [ ] **Step 5: Run startup and configuration tests**

Run: `npx vitest run src/cli/startup.test.ts src/config/env.test.ts src/server/http.test.ts`

Expected: PASS, including the exact local port URL and public URL in SSE state.

- [ ] **Step 6: Run full verification**

Run:

```sh
npx vitest run
npm run typecheck
npm run build
git diff --check
git status --short
```

Expected: all tests pass, TypeScript reports no errors, the production build completes, whitespace checks pass, and only the intended feature files remain changed.

- [ ] **Step 7: Commit**

```sh
git add src/cli/startup.ts src/cli/startup.test.ts src/index.ts
git commit -m "feat: wire public download URL"
```
