# Downloaded Torrent Detail Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dedicated completed-torrent detail route that preserves and displays source descriptions, the originally selected base folder, the exact torrent root, and every downloaded file path.

**Architecture:** Extend the existing search-result → HTTP input → queue → history pipeline with optional description and path metadata. WebTorrent remains the authority for resolved relative file paths; a small pure helper converts them into normalized absolute locations at completion. The typed URL parser owns `/downloads/:id`, while a focused React component renders the durable history record plus matching live seed statistics.

**Tech Stack:** Node.js >= 22, TypeScript 6, WebTorrent 2, React 19, react-router 8, Vitest 4, Testing Library, CSS.

**Spec:** `docs/superpowers/specs/2026-07-22-downloaded-torrent-detail-design.md`

## Global Constraints

- Only completed history entries receive detail pages; active, paused, and failed rows retain their current behavior.
- Do not infer paths from a torrent display name. Capture `torrent.files[].path` from WebTorrent.
- Display the base folder saved when the download started before the derived root and full file list.
- Persist descriptions only when an existing source response supplies one; do not add secondary source requests.
- Render descriptions as plain React text, never HTML.
- New persisted fields must remain optional so existing queue and history JSON loads without migration.
- Preserve existing `/downloads/settings` and `/downloads/help` overlay routes.
- Legacy entries show explicit unavailable copy instead of guessed exact paths.
- Use `rtk` as the prefix for every shell command.

## File Map

- Modify `src/sources/types.ts`, `src/sources/yts.ts`, and `src/sources/rss.ts` to expose descriptions already present in source responses.
- Create `src/sources/yts.test.ts`; modify `src/sources/rss.test.ts` to lock down description extraction.
- Modify `src/download/types.ts`, `src/download/engine.ts`, `src/download/queue.ts`, and `src/download/history.ts` to carry description and file metadata through completion.
- Create `src/download/paths.ts` and `src/download/paths.test.ts` for cross-platform absolute/root path derivation.
- Modify `src/download/engine.test.ts` and `src/download/queue.test.ts` for metadata capture and durable history behavior.
- Modify `src/server/http.ts` and `src/server/http.test.ts` to accept the optional description in download requests.
- Modify `src/web/store.ts`, `src/web/App.tsx`, `src/web/App.test.tsx`, `src/web/components/Results.tsx`, and `src/web/components/Results.test.tsx` to propagate descriptions and make history deletion awaitable.
- Modify `src/web/routes.ts` and `src/web/routes.test.ts` for `/downloads/:id`.
- Create `src/web/components/DownloadedTorrentDetail.tsx` and `src/web/components/DownloadedTorrentDetail.test.tsx` for detail rendering and local keyboard/actions.
- Modify `src/web/components/Downloads.tsx` and `src/web/components/Downloads.test.tsx` for completed-row navigation.
- Modify `src/web/theme.css` for readable, responsive descriptions and paths.

---

### Task 1: Extract optional descriptions from source responses

**Files:**
- Modify: `src/sources/types.ts`
- Modify: `src/sources/yts.ts`
- Create: `src/sources/yts.test.ts`
- Modify: `src/sources/rss.ts`
- Test: `src/sources/rss.test.ts`

**Interfaces:**
- Consumes: existing YTS JSON and WordPress RSS responses.
- Produces: `TorrentResult.description?: string`; exported pure `mapYtsResponse(json: YtsResponse): TorrentResult[]` for deterministic tests.

- [ ] **Step 1: Write failing source-mapping tests**

Create `src/sources/yts.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { mapYtsResponse } from "./yts";

describe("mapYtsResponse", () => {
  it("copies a movie description onto each torrent variant", () => {
    const results = mapYtsResponse({ data: { movies: [{
      title_long: "Example (2026)",
      description_full: "A complete source description.",
      torrents: [{ hash: "A".repeat(40), quality: "1080p", size_bytes: 10 }],
    }] } });
    expect(results[0]).toMatchObject({
      description: "A complete source description.",
      infoHash: "a".repeat(40),
    });
  });

  it("omits blank descriptions", () => {
    const results = mapYtsResponse({ data: { movies: [{
      title: "Example",
      description_full: "   ",
      torrents: [{ hash: "B".repeat(40) }],
    }] } });
    expect(results[0]).not.toHaveProperty("description");
  });
});
```

In `src/sources/rss.test.ts`, extend the item helper to accept a description and add:

```ts
it("maps a WordPress RSS description without interpreting its markup", async () => {
  const hash = `a${"0".repeat(39)}`;
  mockFetch.mockResolvedValueOnce(page(feed(
    `<item><title>Game</title><description><![CDATA[Source summary]]></description>` +
    `<a href="magnet:?xt=urn:btih:${hash}&amp;dn=x">magnet</a></item>`,
  )));
  const [result] = await fetchWordpressRss("https://x.site", "fitgirl", "");
  expect(result?.description).toBe("Source summary");
});
```

- [ ] **Step 2: Run the tests and confirm the contract is absent**

Run: `rtk npx vitest run src/sources/yts.test.ts src/sources/rss.test.ts`

Expected: FAIL because `mapYtsResponse` is not exported and `TorrentResult` has no description mapping.

- [ ] **Step 3: Add the optional result field and pure mappings**

Add to `TorrentResult` in `src/sources/types.ts`:

```ts
description?: string;
```

In `src/sources/yts.ts`, add `description_full?: string` to `YtsMovie`, export `YtsResponse`, and extract the current loop into:

```ts
export function mapYtsResponse(json: YtsResponse): TorrentResult[] {
  const out: TorrentResult[] = [];
  for (const movie of json.data?.movies ?? []) {
    const base = movie.title_long || movie.title || "Unknown";
    const description = movie.description_full?.trim() || undefined;
    for (const t of movie.torrents ?? []) {
      if (!t.hash) continue;
      const infoHash = t.hash.toLowerCase();
      const tag = [t.quality, t.type].filter(Boolean).join(" ");
      const name = tag ? `${base} [${tag}]` : base;
      out.push({
        infoHash,
        name,
        description,
        sizeBytes: t.size_bytes ?? 0,
        seeders: t.seeds ?? 0,
        leechers: t.peers ?? 0,
        source: "yts",
        magnet: buildMagnet(infoHash, name),
        added: movie.date_uploaded_unix,
      });
    }
  }
  return out;
}
```

Make `search()` return `mapYtsResponse(await fetchMovies(params, opts))`.

In `src/sources/rss.ts`, add a small CDATA-aware text extractor and include it in the result:

```ts
function rssText(item: string, tag: string): string | undefined {
  const raw = item.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i"))?.[1] ?? "";
  const value = unescapeEntities(raw.replace(/^<!\\[CDATA\\[/, "").replace(/\\]\\]>$/, "")).trim();
  return value || undefined;
}

const description = rssText(item, "description");
out.push({ infoHash, name, description, sizeBytes: 0, seeders: 0, leechers: 0, source, magnet, added });
```

Do not strip or render description HTML here; the current feeds supply text/excerpts, and React will render any markup-looking content as text.

- [ ] **Step 4: Run focused tests and typecheck**

Run: `rtk npx vitest run src/sources/yts.test.ts src/sources/rss.test.ts`

Expected: PASS.

Run: `rtk npm run typecheck`

Expected: clean.

- [ ] **Step 5: Commit the source contract**

```bash
rtk git add src/sources/types.ts src/sources/yts.ts src/sources/yts.test.ts src/sources/rss.ts src/sources/rss.test.ts
rtk git commit -m "feat(sources): capture torrent descriptions"
```

---

### Task 2: Carry descriptions through HTTP, queue, and history

**Files:**
- Modify: `src/download/types.ts`
- Modify: `src/download/queue.ts`
- Modify: `src/download/history.ts`
- Modify: `src/server/http.ts`
- Test: `src/server/http.test.ts`
- Modify: `src/web/store.ts`
- Modify: `src/web/App.tsx`
- Test: `src/web/App.test.tsx`
- Modify: `src/web/components/Results.tsx`
- Test: `src/web/components/Results.test.tsx`
- Modify: `src/web/components/Downloads.tsx`

**Interfaces:**
- Consumes: Task 1's `TorrentResult.description?: string`.
- Produces: `AddInput.description?: string`, `QueueItem.description?: string`, and `HistoryItem.description?: string`; the Store download input accepts the same optional field.

- [ ] **Step 1: Add failing UI and HTTP propagation tests**

In `src/web/components/Results.test.tsx`, give the first fixture `description: "Source description"`, click its download action, and assert:

```ts
expect(view.store.startDownload).toHaveBeenCalledWith(expect.objectContaining({
  id: "one",
  description: "Source description",
}));
```

In the existing App payload test in `src/web/App.test.tsx`, add `description: "Source description"` to `input`; the existing exact `toHaveBeenCalledWith("/api/downloads", input)` assertion then covers App propagation.

In `src/server/http.test.ts`, add:

```ts
it("passes an optional source description to the download queue", async () => {
  const { base, core } = await start();
  const startDownload = vi.spyOn(core, "startDownload").mockResolvedValue({ ok: true });
  await fetch(`${base}/api/downloads`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "described",
      name: "Described",
      magnet: "magnet:?xt=urn:btih:described",
      description: "Source description",
    }),
  });
  expect(startDownload).toHaveBeenCalledWith(expect.objectContaining({
    description: "Source description",
  }));
});
```

- [ ] **Step 2: Run tests to verify description is dropped**

Run: `rtk npx vitest run src/web/components/Results.test.tsx src/web/App.test.tsx src/server/http.test.ts`

Expected: FAIL because download input types/call sites and the HTTP mapper omit `description`.

- [ ] **Step 3: Extend the durable metadata types**

Add `description?: string` to `QueueItem` in `src/download/types.ts`, `HistoryItem` in `src/download/history.ts`, and `AddInput` in `src/download/queue.ts`. When a new queue item is constructed, assign `description: input.description`; when `recordHistory()` builds the record, assign `description: it.description`.

No loader migration is needed: `isQueueItem()` and `isHistoryItem()` already validate only required identity fields and preserve the original object.

- [ ] **Step 4: Accept description at the server boundary**

Add `description?: unknown` to `DownloadInput` in `src/server/http.ts`, then include:

```ts
description: typeof body.description === "string" && body.description.trim()
  ? body.description
  : undefined,
```

in the object passed to `core.startDownload()`.

- [ ] **Step 5: Propagate the field through the web Store and call sites**

In `src/web/store.ts` and the local `startDownload` input in `src/web/App.tsx`, add `description?: string`.

In all three search-result download paths in `src/web/components/Results.tsx`, include:

```ts
description: result.description,
```

In both history redownload paths in `src/web/components/Downloads.tsx`, include:

```ts
description: item.description,
```

- [ ] **Step 6: Run focused tests and typecheck**

Run: `rtk npx vitest run src/web/components/Results.test.tsx src/web/App.test.tsx src/server/http.test.ts src/download/queue.test.ts`

Expected: PASS.

Run: `rtk npm run typecheck`

Expected: clean.

- [ ] **Step 7: Commit end-to-end description propagation**

```bash
rtk git add src/download/types.ts src/download/queue.ts src/download/history.ts src/server/http.ts src/server/http.test.ts src/web/store.ts src/web/App.tsx src/web/App.test.tsx src/web/components/Results.tsx src/web/components/Results.test.tsx src/web/components/Downloads.tsx
rtk git commit -m "feat(downloads): persist source descriptions"
```

---

### Task 3: Capture and persist exact downloaded paths

**Files:**
- Create: `src/download/paths.ts`
- Create: `src/download/paths.test.ts`
- Modify: `src/download/types.ts`
- Modify: `src/download/engine.ts`
- Test: `src/download/engine.test.ts`
- Modify: `src/download/queue.ts`
- Test: `src/download/queue.test.ts`
- Modify: `src/download/history.ts`

**Interfaces:**
- Consumes: WebTorrent `torrent.files[].path` and the immutable `QueueItem.dir`.
- Produces:
  - `resolveDownloadPaths(baseDir: string, relativeFilePaths: readonly string[]): { rootPath?: string; filePaths?: string[] }`
  - `TorrentMeta.filePaths: string[]`
  - `QueueItem.relativeFilePaths?: string[]`
  - `HistoryItem.rootPath?: string` and `HistoryItem.filePaths?: string[]`.

- [ ] **Step 1: Write failing path-helper tests**

Create `src/download/paths.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { resolveDownloadPaths } from "./paths";

describe("resolveDownloadPaths", () => {
  it("prepends a POSIX base and derives a multi-file root", () => {
    expect(resolveDownloadPaths("/downloads", [
      "Movie/Movie.mkv",
      "Movie/Subtitles/en.srt",
    ])).toEqual({
      rootPath: "/downloads/Movie",
      filePaths: [
        "/downloads/Movie/Movie.mkv",
        "/downloads/Movie/Subtitles/en.srt",
      ],
    });
  });

  it("uses the single file as a single-file torrent root", () => {
    expect(resolveDownloadPaths("/downloads", ["Movie.mkv"])).toEqual({
      rootPath: "/downloads/Movie.mkv",
      filePaths: ["/downloads/Movie.mkv"],
    });
  });

  it("uses the base when multiple files have no common torrent directory", () => {
    expect(resolveDownloadPaths("/downloads", ["one.mkv", "two.srt"]).rootPath)
      .toBe("/downloads");
  });

  it("normalizes Windows drive paths independent of the test host", () => {
    expect(resolveDownloadPaths("C:\\Media", ["Movie/Movie.mkv"]).filePaths)
      .toEqual(["C:\\Media\\Movie\\Movie.mkv"]);
  });

  it("returns unavailable metadata for an empty file list", () => {
    expect(resolveDownloadPaths("/downloads", [])).toEqual({});
  });
});
```

- [ ] **Step 2: Run the helper tests and confirm the module is missing**

Run: `rtk npx vitest run src/download/paths.test.ts`

Expected: FAIL because `./paths` does not exist.

- [ ] **Step 3: Implement platform-aware location derivation**

Create `src/download/paths.ts`:

```ts
import path from "node:path";

export interface DownloadPaths {
  rootPath?: string;
  filePaths?: string[];
}

function pathApi(baseDir: string): path.PlatformPath {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(baseDir) ? path.win32 : path.posix;
}

export function resolveDownloadPaths(
  baseDir: string,
  relativeFilePaths: readonly string[],
): DownloadPaths {
  if (relativeFilePaths.length === 0) return {};
  const api = pathApi(baseDir);
  const filePaths = relativeFilePaths.map((file) => api.resolve(baseDir, file));
  if (filePaths.length === 1) return { rootPath: filePaths[0], filePaths };

  const top = relativeFilePaths.map((file) => api.normalize(file).split(api.sep)[0]);
  const commonTop = top[0] && top.every((part) => part === top[0]) ? top[0] : null;
  return {
    rootPath: commonTop ? api.resolve(baseDir, commonTop) : api.resolve(baseDir),
    filePaths,
  };
}
```

- [ ] **Step 4: Add a failing WebTorrent metadata test**

In `src/download/engine.test.ts`, mock the default `webtorrent` export with a fake client/torrent EventEmitter. Call `engine.add()`, emit `metadata`, and assert the handler receives:

```ts
expect(onMetadata).toHaveBeenCalledWith(expect.objectContaining({
  files: 2,
  filePaths: ["Movie/Movie.mkv", "Movie/Subtitles/en.srt"],
}));
```

Keep the existing throttle tests using the same mock client's `throttleDownload`, `throttleUpload`, and `torrentPort` fields.

- [ ] **Step 5: Expose WebTorrent file paths**

Add `filePaths: string[]` to `TorrentMeta` in `src/download/engine.ts`, then add this property to the metadata callback:

```ts
filePaths: torrent.files?.map((file) => file.path) ?? [],
```

Run: `rtk npx vitest run src/download/engine.test.ts`

Expected: PASS.

- [ ] **Step 6: Add a failing queue-to-history test**

In `src/download/queue.test.ts`, mock `./engine` so `add()` captures `AddHandlers`. Add a test that:

1. calls `q.add()` with `description: "Source description"` and `/downloads`;
2. invokes captured `onMetadata` with `filePaths: ["Movie/Movie.mkv", "Movie/Subtitles/en.srt"]`;
3. invokes captured `onDone`;
4. expects `q.getHistory()[0]` to contain `description`, `rootPath`, and both absolute `filePaths`.

The central assertion is:

```ts
expect(q.getHistory()[0]).toMatchObject({
  description: "Source description",
  rootPath: "/downloads/Movie",
  filePaths: [
    "/downloads/Movie/Movie.mkv",
    "/downloads/Movie/Subtitles/en.srt",
  ],
});
```

- [ ] **Step 7: Persist captured locations at completion**

Add `relativeFilePaths?: string[]` to `QueueItem`; add `rootPath?: string` and `filePaths?: string[]` to `HistoryItem`.

In the queue metadata handler, preserve the exact WebTorrent list:

```ts
it.relativeFilePaths = meta.filePaths;
```

In `recordHistory()`, derive and spread the durable locations:

```ts
const locations = resolveDownloadPaths(it.dir, it.relativeFilePaths ?? []);
const rec: HistoryItem = {
  id: it.id,
  name: it.name,
  source: it.source,
  description: it.description,
  seeders: it.seeders,
  sizeBytes: it.totalBytes,
  magnet: it.magnet,
  dir: it.dir,
  ...locations,
  completedAt: Date.now(),
};
```

Because the fields are optional and loaders retain objects with the existing required keys, legacy JSON remains compatible.

- [ ] **Step 8: Run path, engine, queue, and type verification**

Run: `rtk npx vitest run src/download/paths.test.ts src/download/engine.test.ts src/download/queue.test.ts`

Expected: PASS.

Run: `rtk npm run typecheck`

Expected: clean.

- [ ] **Step 9: Commit exact path capture**

```bash
rtk git add src/download/paths.ts src/download/paths.test.ts src/download/types.ts src/download/engine.ts src/download/engine.test.ts src/download/queue.ts src/download/queue.test.ts src/download/history.ts
rtk git commit -m "feat(downloads): persist exact torrent file paths"
```

---

### Task 4: Add the typed completed-download route

**Files:**
- Modify: `src/web/routes.ts`
- Test: `src/web/routes.test.ts`

**Interfaces:**
- Consumes: the existing `Route`, overlay parsing, and query helpers.
- Produces: `Route.downloadId: string | null` and `downloadDetailPath(id: string): string`.

- [ ] **Step 1: Write failing route tests**

Extend `src/web/routes.test.ts`:

```ts
it("maps an encoded completed-download ID", () => {
  expect(parseRoute("/downloads/hash%20value", "")).toEqual({
    view: "browser",
    section: "downloads",
    overlay: null,
    downloadId: "hash value",
    query: "",
    redirect: false,
  });
});

it("keeps reserved download overlays out of detail IDs", () => {
  expect(parseRoute("/downloads/settings", "").overlay).toBe("settings");
  expect(parseRoute("/downloads/help", "").overlay).toBe("help");
});

it("rejects detail shapes outside downloads and malformed IDs", () => {
  expect(parseRoute("/movies/hash", "").redirect).toBe(true);
  expect(parseRoute("/downloads/%", "").redirect).toBe(true);
  expect(parseRoute("/downloads/hash/extra", "").redirect).toBe(true);
});

it("builds an encoded download detail path", () => {
  expect(downloadDetailPath("hash value")).toBe("/downloads/hash%20value");
});
```

Update existing exact route expectations to include `downloadId: null`.

- [ ] **Step 2: Run tests and confirm failures**

Run: `rtk npx vitest run src/web/routes.test.ts`

Expected: FAIL because the route model and builder do not support detail IDs.

- [ ] **Step 3: Extend the pure route parser**

Add `downloadId: string | null` to `Route`. In `parseRoute()`, handle a second segment in this order:

1. known overlay → existing overlay route with `downloadId: null`;
2. `section === "downloads"` and exactly two segments → safely decoded `downloadId`;
3. otherwise → redirect route.

Use a helper that catches malformed percent encodings:

```ts
function decodeSegment(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function downloadDetailPath(id: string): string {
  return `/downloads/${encodeURIComponent(id)}`;
}
```

Ensure `/`, section routes, overlays, and redirect objects all set `downloadId: null` explicitly.

- [ ] **Step 4: Run route tests and typecheck**

Run: `rtk npx vitest run src/web/routes.test.ts`

Expected: PASS.

Run: `rtk npm run typecheck`

Expected: clean. Exact route fixtures were updated in Step 1; App can ignore the new field until Task 6.

- [ ] **Step 5: Commit route support**

```bash
rtk git add src/web/routes.ts src/web/routes.test.ts
rtk git commit -m "feat(web): route completed download details"
```

---

### Task 5: Build the downloaded-torrent detail component

**Files:**
- Create: `src/web/components/DownloadedTorrentDetail.tsx`
- Create: `src/web/components/DownloadedTorrentDetail.test.tsx`
- Modify: `src/web/theme.css`

**Interfaces:**
- Consumes: `HistoryItem`, optional matching `SeedItem`, action callbacks, existing formatters, `Panel`, `Rule`, and `RowActions`.
- Produces:

```ts
interface DownloadedTorrentDetailProps {
  item?: HistoryItem;
  seed?: SeedItem;
  onBack(): void;
  onDownloadAgain(item: HistoryItem): void;
  onRemove(item: HistoryItem): Promise<boolean>;
}
```

- [ ] **Step 1: Write rendering, legacy, action, and keyboard tests**

Create `src/web/components/DownloadedTorrentDetail.test.tsx` with jsdom and a complete fixture:

```ts
const item: HistoryItem = {
  id: "abc",
  name: "Movie",
  source: "yts",
  description: "A full source description.",
  seeders: 12,
  sizeBytes: 1024,
  magnet: "magnet:?xt=urn:btih:abc",
  dir: "/downloads",
  rootPath: "/downloads/Movie",
  filePaths: ["/downloads/Movie/Movie.mkv", "/downloads/Movie/Subtitles/en.srt"],
  completedAt: 1_700_000_000_000,
};
```

Tests must assert:

```ts
expect(view.getByText("A full source description.")).toBeTruthy();
expect(view.getByText("/downloads")).toBeTruthy();
expect(view.getByText("/downloads/Movie")).toBeTruthy();
expect(view.getByText("/downloads/Movie/Movie.mkv")).toBeTruthy();
expect(view.getByText("/downloads/Movie/Subtitles/en.srt")).toBeTruthy();
```

Also cover:

- a matching seed renders status, upload speed, uploaded bytes, and peers;
- `item={undefined}` renders “Download not found” and Back;
- missing `description`, `rootPath`, and `filePaths` render the two approved unavailable messages;
- Download again receives the exact history item;
- successful Remove (`Promise.resolve(true)`) does not call Back itself because App owns navigation;
- failed Remove (`Promise.resolve(false)`) leaves content mounted;
- Back and an unmodified `Escape` invoke `onBack`, while modified Escape does not.

- [ ] **Step 2: Run the component test and confirm the module is missing**

Run: `rtk npx vitest run src/web/components/DownloadedTorrentDetail.test.tsx`

Expected: FAIL because the component does not exist.

- [ ] **Step 3: Implement the focused detail component**

Use a reusable row local to the component:

```tsx
function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="download-detail-row">
    <span className="dim download-detail-label">{label}</span>
    <span className="download-detail-value">{children}</span>
  </div>;
}
```

Render `Panel title="download details" width={80}` with these exact sections:

- header: cleaned name plus `seed?.status ?? "completed"`;
- metadata: source or `unknown`, ID, formatted size, seed count or `unknown`, `item.filePaths?.length ?? "unknown"`, formatted completion time, magnet;
- live seeding rows only when `seed` exists;
- Description heading and `cleanText(item.description)` or `No description available.`;
- Paths heading, base folder, exact root or legacy copy, and an ordered list of every `filePaths` entry;
- `RowActions` with `download again`, `remove`, and `back`.

Register an effect for plain Escape:

```tsx
useEffect(() => {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !isPlainShortcut(event)) return;
    event.preventDefault();
    onBack();
  };
  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}, [onBack]);
```

The component calls `void onRemove(item)` and does not navigate on its own.

- [ ] **Step 4: Add non-truncating responsive styles**

Append focused rules to `src/web/theme.css`:

```css
.download-detail {
  min-width: 0;
  width: min(80ch, 100%);
}

.download-detail-row {
  display: grid;
  gap: 1ch;
  grid-template-columns: 12ch minmax(0, 1fr);
}

.download-detail-value,
.download-detail-description,
.download-detail-path {
  min-width: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.download-detail-files {
  margin: 0;
  padding-left: 4ch;
}

@media (max-width: 700px) {
  .download-detail-row {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
```

- [ ] **Step 5: Run component tests and typecheck**

Run: `rtk npx vitest run src/web/components/DownloadedTorrentDetail.test.tsx`

Expected: PASS.

Run: `rtk npm run typecheck`

Expected: clean.

- [ ] **Step 6: Commit the isolated detail view**

```bash
rtk git add src/web/components/DownloadedTorrentDetail.tsx src/web/components/DownloadedTorrentDetail.test.tsx src/web/theme.css
rtk git commit -m "feat(web): render downloaded torrent details"
```

---

### Task 6: Integrate completed-row navigation and action outcomes

**Files:**
- Modify: `src/web/components/Downloads.tsx`
- Test: `src/web/components/Downloads.test.tsx`
- Modify: `src/web/store.ts`
- Modify: `src/web/App.tsx`
- Test: `src/web/App.test.tsx`

**Interfaces:**
- Consumes: Task 4's `route.downloadId`/`downloadDetailPath()` and Task 5's `DownloadedTorrentDetail` props.
- Produces: `Downloads({ onOpenHistory(id: string): void })`; `Store.removeHistory(id: string): Promise<ActionResponse>`; complete route/action behavior.

- [ ] **Step 1: Write failing Downloads interaction tests**

Change the Downloads test helper to render:

```tsx
const onOpenHistory = vi.fn();
const rendered = render(
  <StoreContext.Provider value={store}>
    <Downloads onOpenHistory={onOpenHistory} />
  </StoreContext.Provider>,
);
return { ...rendered, store, onOpenHistory };
```

Replace the recent-row double-click redownload expectation with:

```ts
it("opens a completed torrent by click or Enter", () => {
  const view = renderDownloads();
  fireEvent.click(view.getByRole("button", { name: /Recent/ }));
  expect(view.onOpenHistory).toHaveBeenCalledWith("recent");

  view.onOpenHistory.mockClear();
  fireEvent.keyDown(window, { key: "Enter" });
  expect(view.onOpenHistory).toHaveBeenCalledWith("recent");
});
```

Keep `d` asserting download again. Add an action-isolation test that focuses the recent item via keyboard, clicks `download again` and `remove`, and asserts `onOpenHistory` was not called by either action.

- [ ] **Step 2: Run the Downloads tests and verify failure**

Run: `rtk npx vitest run src/web/components/Downloads.test.tsx`

Expected: FAIL because `Downloads` has no navigation callback and Enter still redownloads.

- [ ] **Step 3: Make completed rows open details**

Change the export to:

```tsx
export function Downloads({ onOpenHistory }: { onOpenHistory(id: string): void }) {
```

For a recent item, map plain Enter to `onOpenHistory(recentItem.id)` and retain `d` for `startDownload`. Pass a RecentRow `onEnter` that calls `onOpenHistory(item.id)`. Its single click should first update cursor/region, then immediately call `onEnter(item)`. Active-row behavior remains unchanged.

- [ ] **Step 4: Add failing App route and action tests**

Extend the `baseState.history` fixture in a focused describe block with the complete Task 5 history record. Add tests that assert:

```ts
const view = hydrate(state, "/downloads/abc");
expect(view.getByText("A full source description.")).toBeTruthy();
expect(currentPath(view)).toBe("/downloads/abc");
```

Also cover:

- clicking the completed row changes the path to `/downloads/abc`;
- `/downloads/missing` renders “Download not found”;
- Back and Escape change the path to `/downloads`;
- a matching seed's live statistics render;
- `download again` posts the complete payload including description and moves to `/downloads`;
- successful Remove resolves `{ ok: true }` and moves to `/downloads`;
- failed Remove resolves `{ ok: false, error: "remove failed" }`, stays on `/downloads/abc`, and shows the notice;
- the last-route POST on a detail route receives `{ path: "/downloads" }`.

- [ ] **Step 5: Make history removal awaitable**

Import `ActionResponse` into `src/web/store.ts` and change:

```ts
removeHistory(id: string): Promise<ActionResponse>;
```

In `src/web/App.tsx`, return the existing action promise:

```ts
const removeHistory = useCallback((id: string): Promise<ActionResponse> => {
  return runAction(`/api/history/${encodeURIComponent(id)}/delete`);
}, [runAction]);
```

Existing list call sites may intentionally ignore the returned promise with `void removeHistory(id)`.

- [ ] **Step 6: Render route-owned detail state in App**

Import `DownloadedTorrentDetail`, `downloadDetailPath`, and `HistoryItem`. Add callbacks:

```tsx
const closeDownloadDetail = useCallback((): void => {
  go(sectionPath("downloads", query));
}, [go, query]);

const openDownloadDetail = useCallback((id: string): void => {
  go(downloadDetailPath(id));
}, [go]);

const removeDownloadedItem = useCallback(async (item: HistoryItem): Promise<boolean> => {
  const result = await removeHistory(item.id);
  if (result.ok) closeDownloadDetail();
  return result.ok;
}, [closeDownloadDetail, removeHistory]);
```

Resolve route data without guessing:

```tsx
const downloadItem = route.downloadId
  ? state.history.find((item) => item.id === route.downloadId)
  : undefined;
const downloadSeed = route.downloadId
  ? state.seeds.find((seed) => seed.id === route.downloadId)
  : undefined;
```

In the content slot, use:

```tsx
{children ?? (section === "downloads"
  ? route.downloadId
    ? <DownloadedTorrentDetail
        item={downloadItem}
        seed={downloadSeed}
        onBack={closeDownloadDetail}
        onDownloadAgain={(item) => startDownload({
          id: item.id,
          name: item.name,
          magnet: item.magnet,
          source: item.source,
          description: item.description,
          sizeBytes: item.sizeBytes,
          seeders: item.seeders,
        })}
        onRemove={removeDownloadedItem}
      />
    : <Downloads onOpenHistory={openDownloadDetail} />
  : section === "seeding" ? <Seeding /> : <Results />)}
```

Set `captureMode` to `"esc"` while `route.downloadId` is non-null so the global Escape handler does not also switch panes:

```tsx
useEffect(() => {
  if (!route.downloadId) return;
  setCaptureMode("esc");
  return () => setCaptureMode("none");
}, [route.downloadId]);
```

Persist last route with `sectionPath(section, query)` as today, which deliberately records `/downloads`, not the item URL.

- [ ] **Step 7: Run integration tests and typecheck**

Run: `rtk npx vitest run src/web/components/Downloads.test.tsx src/web/components/DownloadedTorrentDetail.test.tsx src/web/App.test.tsx src/web/routes.test.ts`

Expected: PASS.

Run: `rtk npm run typecheck`

Expected: clean.

- [ ] **Step 8: Commit route integration**

```bash
rtk git add src/web/components/Downloads.tsx src/web/components/Downloads.test.tsx src/web/store.ts src/web/App.tsx src/web/App.test.tsx
rtk git commit -m "feat(web): open completed torrent detail pages"
```

---

### Task 7: Regression coverage and release verification

**Files:**
- None (verification only).

**Interfaces:**
- Consumes: all preceding tasks.
- Produces: a green full suite, typecheck, and production build with no uncommitted fixups.

- [ ] **Step 1: Run the complete test suite**

Run: `rtk npm test`

Expected: PASS, including legacy persisted records, source adapters, queue/seeding behavior, route parsing, touch/keyboard actions, and the new detail page.

- [ ] **Step 2: Run static type verification**

Run: `rtk npm run typecheck`

Expected: clean TypeScript output.

- [ ] **Step 3: Run the production build**

Run: `rtk npm run build`

Expected: successful server and Vite bundles with postbuild completion.

- [ ] **Step 4: Perform a focused manual smoke test**

Run: `rtk npm start`

Expected: torlink starts from the production bundle created in Step 3 and opens its local UI. Then verify:

1. Start a source-backed download with a description and a multi-file payload.
2. After completion, click its Recently downloaded row once.
3. Confirm the URL is `/downloads/<encoded-id>`.
4. Confirm the selected base folder is first, followed by the exact root and every full file path.
5. Confirm description, durable metadata, and current seed statistics are visible.
6. Confirm browser Back, Back, and Escape return to Downloads.
7. Confirm Download again returns to Downloads and preserves description.
8. Confirm a failed Remove stays on the detail; a successful Remove returns to Downloads.
9. Open a legacy history entry and confirm exact paths are marked unavailable rather than guessed.
