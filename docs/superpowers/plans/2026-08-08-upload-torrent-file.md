# Upload .torrent File Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a button in the Downloads panel that opens the native file picker, parses the chosen `.torrent` server-side, and starts the download through the existing folder-confirmation flow.

**Architecture:** Two hops. `POST /api/torrents` takes raw `.torrent` bytes, parses them with `parse-torrent`, stores the file in the existing per-torrent metadata cache, and returns `{id, name, magnet, sizeBytes}` — it starts nothing. The web client feeds that result into the existing `startDownload({..., confirmTarget: true})` path, so the folder prompt, `POST /api/downloads`, `Core.startDownload`, and `queue.add` are all reused untouched. Separately, `DownloadQueue` learns to prefer a stored `.torrent` file over the magnet when starting the engine.

**Tech Stack:** TypeScript, Node `node:http`, `parse-torrent@11`, `webtorrent@2`, React 19, Vitest (+ jsdom, @testing-library/react).

## Global Constraints

- Node ESM TypeScript throughout. Relative imports have no file extension in this repo (`from "./persist"`).
- Tests run with `npx vitest run <path>`. Typecheck with `npm run typecheck`.
- Do NOT change `AddInput`, `StartDownloadInput`, `QueueItem`, or `Core`. The uploaded torrent flows through the existing download shapes.
- `parse-torrent` is already a direct dependency (`^11.0.21`). Do not add or bump dependencies.
- Upload body cap: 2 MB (`2 * 1024 * 1024`). Separate from the existing 1 MB JSON cap.
- Exact user-facing copy, verbatim:
  - invalid file: `Not a valid .torrent file`
  - too large: `payload too large`
  - unreachable/unknown failure: `Couldn't read that .torrent file.`
  - duplicates: `Already downloading: <name>` / `Already seeding: <name>` / `Already downloaded: <name>`
  - button label: `⬆ .torrent`
- The uploaded torrent has no search source: never set `source` on the download input.

## File Structure

| File | Responsibility |
|---|---|
| `src/download/queue.ts` (modify, `startEngine` ~line 127) | Prefer the stored `.torrent` file over the magnet as engine source |
| `src/download/queue.test.ts` (modify) | Cover that preference and its fallback |
| `src/server/torrent-upload.ts` (create) | Parse raw bytes → `{id, name, magnet, sizeBytes}` or a duplicate/invalid result. Pure, no HTTP. |
| `src/server/torrent-upload.test.ts` (create) | Unit tests for the parser module |
| `src/server/http.ts` (modify) | `readBinary` reader + `POST /api/torrents` route wiring |
| `src/server/http.test.ts` (modify) | Endpoint tests over a real server |
| `src/web/api.ts` (modify) | `uploadTorrent(file)` fetch helper + its response type |
| `src/web/components/UploadTorrentButton.tsx` (create) | Button + hidden file input + dispatch to `startDownload` or a notice |
| `src/web/components/UploadTorrentButton.test.tsx` (create) | Component behavior |
| `src/web/components/Panel.tsx` (modify) | Optional `action` slot rendered at the top of the panel body |
| `src/web/theme.css` (modify) | `.panel-action-row` |
| `src/web/components/Downloads.tsx` (modify, ~line 118) | Pass the button as the panel `action` |
| `src/web/components/Downloads.test.tsx` (modify) | Button is present in the Downloads panel |

Task order: server-side first (1–3), then client (4–6). Each task ends green and committed.

---

### Task 1: Queue prefers stored .torrent metadata over the magnet

**Files:**
- Modify: `src/download/queue.ts` (`startEngine`, ~line 127)
- Test: `src/download/queue.test.ts`

**Interfaces:**
- Consumes: `torrentMetaExists(id: string): boolean` and `torrentMetaPath(id: string): string` from `./persist` — both already imported at the top of `queue.ts`.
- Produces: nothing new. Behavior change only: `startEngine` passes a `.torrent` path as the engine `source` when one is cached.

**Context:** `TorrentEngine.add(id, source, dir, handlers, announce)` already accepts a magnet URI, an infoHash, **or a path to a `.torrent` file** — see the comment at `src/download/engine.ts:70`. `startSeeding` (`src/download/queue.ts:400`) already uses exactly this `torrentMetaExists ? torrentMetaPath : magnet` pattern; this task applies the same rule to downloads.

The existing engine mock in `queue.test.ts` throws away the `source` argument. Widen it to record every `add` call so the source can be asserted.

**Watch out:** these are the first tests in this file to call `queue.add()`, which triggers `void this.persist()` — a real write to the state dir. Pin it to a temp dir at the very top of `queue.test.ts`, before any other import, exactly as `src/server/http.test.ts:6` does:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.TORLINK_STATE_DIR = mkdtempSync(join(tmpdir(), "torlink-queue-state-"));
```

- [ ] **Step 1: Widen the engine mock to record add() calls**

In `src/download/queue.test.ts`, replace the `engine` hoisted object and the `vi.mock("./engine", ...)` block (top of file, ~lines 6–28) with:

```ts
const engine = vi.hoisted(() => ({
  handlers: undefined as AddHandlers | undefined,
  adds: [] as Array<{ id: string; source: string; dir: string }>,
}));

vi.mock("./engine", () => ({
  TorrentEngine: class {
    add(
      id: string,
      source: string,
      dir: string,
      handlers: AddHandlers,
    ): void {
      engine.handlers = handlers;
      engine.adds.push({ id, source, dir });
    }

    setLimits(): void {}
    stats(): null {
      return null;
    }
    remove(): void {}
    destroy(): void {}
  },
}));
```

- [ ] **Step 2: Write the failing tests**

Append this describe block to the end of `src/download/queue.test.ts`. It mocks `./persist` selectively so no real files are touched — `vi.mock` with `importOriginal` keeps every other persist export real.

```ts
const persistHarness = vi.hoisted(() => ({ existing: new Set<string>() }));

vi.mock("./persist", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./persist")>();
  return {
    ...actual,
    torrentMetaExists: (id: string) => persistHarness.existing.has(id),
    torrentMetaPath: (id: string) => `/meta/${id}.torrent`,
    saveTorrentMeta: async () => {},
  };
});

describe("DownloadQueue engine source", () => {
  it("starts from the stored .torrent file when metadata is cached", () => {
    engine.adds.length = 0;
    persistHarness.existing.add("cached");
    const q = new DownloadQueue();

    q.add({ id: "cached", name: "Cached", magnet: "magnet:?xt=urn:btih:cached" }, "/downloads");

    expect(engine.adds).toContainEqual({
      id: "cached",
      source: "/meta/cached.torrent",
      dir: "/downloads",
    });
    persistHarness.existing.delete("cached");
    q.suspend();
  });

  it("falls back to the magnet when no metadata is cached", () => {
    engine.adds.length = 0;
    const q = new DownloadQueue();

    q.add({ id: "bare", name: "Bare", magnet: "magnet:?xt=urn:btih:bare" }, "/downloads");

    expect(engine.adds).toContainEqual({
      id: "bare",
      source: "magnet:?xt=urn:btih:bare",
      dir: "/downloads",
    });
    q.suspend();
  });
});
```

- [ ] **Step 3: Run the tests to verify the first one fails**

Run: `npx vitest run src/download/queue.test.ts -t "engine source"`
Expected: FAIL — "starts from the stored .torrent file" gets `source: "magnet:?xt=urn:btih:cached"`. The fallback test already passes.

- [ ] **Step 4: Implement the preference**

In `src/download/queue.ts`, replace `startEngine`:

```ts
  private startEngine(item: QueueItem): void {
    // Start from the stored .torrent metadata when we have it — no swarm
    // round-trip to fetch metadata we already hold. Same rule as startSeeding.
    const source = torrentMetaExists(item.id) ? torrentMetaPath(item.id) : item.magnet;
    this.engine.add(item.id, source, item.dir, this.engineHandlers(item.id), this.trackers);
  }
```

- [ ] **Step 5: Run the full queue suite**

Run: `npx vitest run src/download/queue.test.ts`
Expected: PASS, all tests.

- [ ] **Step 6: Commit**

```bash
git add src/download/queue.ts src/download/queue.test.ts
git commit -m "feat(download): start from cached .torrent metadata when present"
```

---

### Task 2: Torrent upload parser module

**Files:**
- Create: `src/server/torrent-upload.ts`
- Test: `src/server/torrent-upload.test.ts`

**Interfaces:**
- Consumes: `DownloadQueue` (`src/download/queue.ts`) methods `has(id)`, `getSeed(id)`, `getHistory()`; `saveTorrentMeta(id, data)` from `src/download/persist`.
- Produces — Task 3 imports both of these by these exact names:

```ts
export type TorrentUploadResult =
  | { kind: "invalid" }
  | { kind: "duplicate"; where: "queue" | "seeding" | "history"; name: string }
  | { kind: "parsed"; id: string; name: string; magnet: string; sizeBytes?: number };

export async function ingestTorrentFile(
  bytes: Buffer,
  queue: DownloadQueue,
): Promise<TorrentUploadResult>;
```

**Context:** This module is deliberately HTTP-free so it can be unit tested without a server. `parse-torrent` v11 is ESM and exports a default `parseTorrent` plus a named `toMagnetURI`. `parseTorrent` throws on garbage input, and can also return an object without an `infoHash` — both count as invalid. Duplicate detection uses the queue accessors that already exist (`has` at `queue.ts:84`, `getSeed` at `:354`, `getHistory` at `:486`).

The test builds a real `.torrent` buffer rather than a fixture file, so there is nothing to check in.

- [ ] **Step 1: Write the failing test**

Create `src/server/torrent-upload.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { Buffer } from "node:buffer";

const saved: Array<{ id: string; bytes: Uint8Array }> = [];
vi.mock("../download/persist", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../download/persist")>();
  return {
    ...actual,
    saveTorrentMeta: async (id: string, bytes: Uint8Array) => {
      saved.push({ id, bytes });
    },
  };
});

const { ingestTorrentFile } = await import("./torrent-upload");
const { default: parseTorrent } = await import("parse-torrent");

// A minimal single-file torrent: one 16-byte piece, one 20-byte SHA-1.
function torrentBytes(name = "Example File"): Buffer {
  const pieces = Buffer.alloc(20, 1).toString("binary");
  const info = `d6:lengthi16e4:name${name.length}:${name}12:piece lengthi16384e6:pieces20:${pieces}e`;
  return Buffer.from(`d8:announce20:udp://tracker.test4:info${info}e`, "binary");
}

function fakeQueue(over: Partial<{
  has: (id: string) => boolean;
  getSeed: (id: string) => { id: string } | undefined;
  getHistory: () => Array<{ id: string; name: string }>;
}> = {}) {
  return {
    has: over.has ?? (() => false),
    getSeed: over.getSeed ?? (() => undefined),
    getHistory: over.getHistory ?? (() => []),
  } as unknown as Parameters<typeof ingestTorrentFile>[1];
}

describe("ingestTorrentFile", () => {
  it("parses a torrent into a download input and caches the metadata", async () => {
    saved.length = 0;
    const bytes = torrentBytes();
    const expectedId = parseTorrent(bytes).infoHash;

    const result = await ingestTorrentFile(bytes, fakeQueue());

    expect(result).toMatchObject({
      kind: "parsed",
      id: expectedId,
      name: "Example File",
      sizeBytes: 16,
    });
    if (result.kind !== "parsed") throw new Error("expected parsed");
    expect(result.magnet).toContain(`urn:btih:${expectedId}`);
    expect(saved).toEqual([{ id: expectedId, bytes }]);
  });

  it("rejects bytes that are not a torrent", async () => {
    saved.length = 0;

    const result = await ingestTorrentFile(Buffer.from("not a torrent at all"), fakeQueue());

    expect(result).toEqual({ kind: "invalid" });
    expect(saved).toEqual([]);
  });

  it("reports a torrent already in the queue and writes nothing", async () => {
    saved.length = 0;
    const bytes = torrentBytes();
    const id = parseTorrent(bytes).infoHash;

    const result = await ingestTorrentFile(bytes, fakeQueue({ has: (candidate) => candidate === id }));

    expect(result).toEqual({ kind: "duplicate", where: "queue", name: "Example File" });
    expect(saved).toEqual([]);
  });

  it("reports a torrent already seeding", async () => {
    const bytes = torrentBytes();
    const id = parseTorrent(bytes).infoHash;

    const result = await ingestTorrentFile(bytes, fakeQueue({ getSeed: () => ({ id }) }));

    expect(result).toEqual({ kind: "duplicate", where: "seeding", name: "Example File" });
  });

  it("reports a torrent already in history", async () => {
    const bytes = torrentBytes();
    const id = parseTorrent(bytes).infoHash;

    const result = await ingestTorrentFile(bytes, fakeQueue({ getHistory: () => [{ id, name: "Old" }] }));

    expect(result).toEqual({ kind: "duplicate", where: "history", name: "Example File" });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/server/torrent-upload.test.ts`
Expected: FAIL — cannot resolve `./torrent-upload`.

- [ ] **Step 3: Write the implementation**

Create `src/server/torrent-upload.ts`:

```ts
import type { Buffer } from "node:buffer";
import parseTorrent, { toMagnetURI } from "parse-torrent";
import { saveTorrentMeta } from "../download/persist";
import type { DownloadQueue } from "../download/queue";

export type TorrentUploadResult =
  | { kind: "invalid" }
  | { kind: "duplicate"; where: "queue" | "seeding" | "history"; name: string }
  | { kind: "parsed"; id: string; name: string; magnet: string; sizeBytes?: number };

interface ParsedTorrent {
  infoHash?: string;
  name?: string;
  length?: number;
}

// Where an id is already known, if anywhere. Order matters: an active download
// outranks a seed, which outranks a finished history entry.
function findDuplicate(id: string, queue: DownloadQueue): "queue" | "seeding" | "history" | null {
  if (queue.has(id)) return "queue";
  if (queue.getSeed(id)) return "seeding";
  if (queue.getHistory().some((item) => item.id === id)) return "history";
  return null;
}

// Parse raw .torrent bytes into something `POST /api/downloads` accepts. Caches
// the file in the per-torrent metadata store so the download starts from local
// metadata instead of re-fetching it from the swarm. Starts nothing itself.
export async function ingestTorrentFile(
  bytes: Buffer,
  queue: DownloadQueue,
): Promise<TorrentUploadResult> {
  let parsed: ParsedTorrent;
  try {
    parsed = parseTorrent(bytes) as ParsedTorrent;
  } catch {
    return { kind: "invalid" };
  }
  if (!parsed.infoHash) return { kind: "invalid" };

  const id = parsed.infoHash;
  const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name : id;

  const where = findDuplicate(id, queue);
  if (where) return { kind: "duplicate", where, name };

  await saveTorrentMeta(id, bytes);

  return {
    kind: "parsed",
    id,
    name,
    // Carries the announce list from the file, so the magnet is a real fallback
    // if the cached metadata ever goes missing.
    magnet: toMagnetURI(parsed as Parameters<typeof toMagnetURI>[0]),
    sizeBytes: typeof parsed.length === "number" ? parsed.length : undefined,
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/server/torrent-upload.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`
Expected: no errors. If `parse-torrent`'s types reject the `toMagnetURI` argument cast, keep the cast narrow — do not widen `ParsedTorrent` to `any`.

- [ ] **Step 6: Commit**

```bash
git add src/server/torrent-upload.ts src/server/torrent-upload.test.ts
git commit -m "feat(server): parse uploaded .torrent bytes into a download input"
```

---

### Task 3: `POST /api/torrents` endpoint

**Files:**
- Modify: `src/server/http.ts`
- Test: `src/server/http.test.ts`

**Interfaces:**
- Consumes: `ingestTorrentFile` and `TorrentUploadResult` from `./torrent-upload` (Task 2).
- Produces — the wire contract Task 4 consumes:
  - `200 { ok: true, id, name, magnet, sizeBytes? }`
  - `200 { ok: true, duplicate: "queue" | "seeding" | "history", name }`
  - `400 { ok: false, error: "Not a valid .torrent file" }`
  - `413 { ok: false, error: "payload too large" }`

**Context:** `http.ts` already has `readJson` (line ~54) with a `MAX_JSON_BODY_BYTES` cap and a `PayloadTooLargeError` class. This task adds a sibling `readBinary` with its own 2 MB cap, because the body here is not JSON. Routes live in `handle()` and are matched as `req.method === "POST" && pathname === "..."` — follow that shape and put the new route directly after the `/api/downloads` block.

- [ ] **Step 1: Write the failing tests**

Append to the main `describe("torlink http server", ...)` block in `src/server/http.test.ts`:

```ts
  it("parses an uploaded .torrent into a download input", async () => {
    const { base } = await start();
    const pieces = Buffer.alloc(20, 1).toString("binary");
    const info = `d6:lengthi16e4:name8:Uploaded12:piece lengthi16384e6:pieces20:${pieces}e`;
    const bytes = Buffer.from(`d8:announce20:udp://tracker.test4:info${info}e`, "binary");

    const res = await fetch(`${base}/api/torrents`, {
      method: "POST",
      headers: { "content-type": "application/x-bittorrent" },
      body: bytes,
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.name).toBe("Uploaded");
    expect(typeof body.id).toBe("string");
    expect(body.magnet).toContain(`urn:btih:${body.id}`);
    expect(body.sizeBytes).toBe(16);
  });

  it("rejects an upload that is not a torrent", async () => {
    const { base } = await start();

    const res = await fetch(`${base}/api/torrents`, {
      method: "POST",
      headers: { "content-type": "application/x-bittorrent" },
      body: Buffer.from("definitely not a torrent"),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Not a valid .torrent file");
  });

  it("rejects an oversized .torrent upload", async () => {
    const { base } = await start();

    const res = await fetch(`${base}/api/torrents`, {
      method: "POST",
      headers: { "content-type": "application/x-bittorrent" },
      body: Buffer.alloc(3 * 1024 * 1024),
    });

    expect(res.status).toBe(413);
    expect((await res.json()).error).toBe("payload too large");
  });

  it("reports an uploaded torrent that is already downloading", async () => {
    const { base, core } = await start();
    const pieces = Buffer.alloc(20, 2).toString("binary");
    const info = `d6:lengthi16e4:name5:Dupe!12:piece lengthi16384e6:pieces20:${pieces}e`;
    const bytes = Buffer.from(`d8:announce20:udp://tracker.test4:info${info}e`, "binary");

    const first = await (await fetch(`${base}/api/torrents`, {
      method: "POST",
      headers: { "content-type": "application/x-bittorrent" },
      body: bytes,
    })).json();
    core.queue.add({ id: first.id, name: first.name, magnet: first.magnet }, "/downloads");

    const res = await fetch(`${base}/api/torrents`, {
      method: "POST",
      headers: { "content-type": "application/x-bittorrent" },
      body: bytes,
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.duplicate).toBe("queue");
    expect(body.name).toBe("Dupe!");
  });
```

Add `import { Buffer } from "node:buffer";` to the top of the file if it is not already imported.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/server/http.test.ts -t "torrent"`
Expected: FAIL — every one gets 404, since `/api/torrents` does not exist.

- [ ] **Step 3: Add the binary body reader**

In `src/server/http.ts`, directly below the `MAX_JSON_BODY_BYTES` constant add:

```ts
const MAX_TORRENT_BODY_BYTES = 2 * 1024 * 1024;
```

and directly below the `readJson` function add:

```ts
// Same cap-and-abort shape as readJson, but the body here is raw .torrent bytes,
// so it resolves a Buffer instead of parsed JSON.
function readBinary(req: IncomingMessage): Promise<Buffer> {
  const declaredLength = Number(req.headers["content-length"]);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_TORRENT_BODY_BYTES) {
    req.resume();
    return Promise.reject(new PayloadTooLargeError());
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;

    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_TORRENT_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    req.once("error", reject);
    req.once("aborted", () => reject(new Error("request aborted")));
    req.once("end", () => {
      if (tooLarge) return;
      resolve(Buffer.concat(chunks));
    });
  });
}
```

Add the imports at the top of the file:

```ts
import { Buffer } from "node:buffer";
import { ingestTorrentFile } from "./torrent-upload";
```

- [ ] **Step 4: Add the route**

In `handle()`, immediately after the closing brace of the `POST /api/downloads` block, insert:

```ts
    if (req.method === "POST" && pathname === "/api/torrents") {
      let bytes: Buffer;
      try {
        bytes = await readBinary(req);
      } catch (error) {
        if (error instanceof PayloadTooLargeError) {
          sendJson(res, 413, { ok: false, error: "payload too large" });
          return;
        }
        throw error;
      }

      const result = await ingestTorrentFile(bytes, opts.core.queue);
      if (result.kind === "invalid") {
        sendJson(res, 400, { ok: false, error: "Not a valid .torrent file" });
        return;
      }
      if (result.kind === "duplicate") {
        sendJson(res, 200, { ok: true, duplicate: result.where, name: result.name });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        id: result.id,
        name: result.name,
        magnet: result.magnet,
        sizeBytes: result.sizeBytes,
      });
      return;
    }
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run src/server/http.test.ts`
Expected: PASS, whole file including the pre-existing tests.

- [ ] **Step 6: Typecheck and commit**

```bash
npm run typecheck
git add src/server/http.ts src/server/http.test.ts
git commit -m "feat(server): add POST /api/torrents for .torrent uploads"
```

---

### Task 4: `uploadTorrent` client helper

**Files:**
- Modify: `src/web/api.ts`
- Test: `src/web/api.test.ts` (create if absent)

**Interfaces:**
- Consumes: the wire contract from Task 3.
- Produces — Task 5 imports these exact names:

```ts
export type TorrentUploadResponse =
  | { ok: true; kind: "parsed"; id: string; name: string; magnet: string; sizeBytes?: number }
  | { ok: true; kind: "duplicate"; where: "queue" | "seeding" | "history"; name: string }
  | { ok: false; error: string };

export async function uploadTorrent(file: File): Promise<TorrentUploadResponse>;
```

**Context:** `src/web/api.ts` currently holds `ActionResponse` and `post`. The new helper sits beside them. It normalizes the three server shapes into a discriminated union so the component never inspects HTTP status codes. A thrown fetch (server down) becomes `{ ok: false, error: "Couldn't read that .torrent file." }` — the same defensive shape `post` uses.

- [ ] **Step 1: Write the failing test**

Create `src/web/api.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadTorrent } from "./api";

function torrentFile(): File {
  return new File([new Uint8Array([1, 2, 3])], "example.torrent");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("uploadTorrent", () => {
  it("returns the parsed torrent on success", async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ ok: true, id: "abc", name: "Example", magnet: "magnet:?xt=urn:btih:abc", sizeBytes: 16 }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const result = await uploadTorrent(torrentFile());

    expect(result).toEqual({
      ok: true, kind: "parsed", id: "abc", name: "Example",
      magnet: "magnet:?xt=urn:btih:abc", sizeBytes: 16,
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/torrents", expect.objectContaining({ method: "POST" }));
  });

  it("returns a duplicate result", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ ok: true, duplicate: "history", name: "Old" }),
      { status: 200, headers: { "content-type": "application/json" } },
    )));

    const result = await uploadTorrent(torrentFile());

    expect(result).toEqual({ ok: true, kind: "duplicate", where: "history", name: "Old" });
  });

  it("surfaces the server error message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ ok: false, error: "Not a valid .torrent file" }),
      { status: 400, headers: { "content-type": "application/json" } },
    )));

    const result = await uploadTorrent(torrentFile());

    expect(result).toEqual({ ok: false, error: "Not a valid .torrent file" });
  });

  it("falls back to a generic message when the request throws", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));

    const result = await uploadTorrent(torrentFile());

    expect(result).toEqual({ ok: false, error: "Couldn't read that .torrent file." });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/web/api.test.ts`
Expected: FAIL — `uploadTorrent` is not exported.

- [ ] **Step 3: Write the implementation**

Append to `src/web/api.ts`:

```ts
export type TorrentUploadResponse =
  | { ok: true; kind: "parsed"; id: string; name: string; magnet: string; sizeBytes?: number }
  | { ok: true; kind: "duplicate"; where: "queue" | "seeding" | "history"; name: string }
  | { ok: false; error: string };

interface TorrentUploadBody {
  ok?: boolean;
  error?: string;
  duplicate?: "queue" | "seeding" | "history";
  id?: string;
  name?: string;
  magnet?: string;
  sizeBytes?: number;
}

const UPLOAD_FAILED = "Couldn't read that .torrent file.";

// Posts the raw file bytes to /api/torrents and flattens the three server
// outcomes (parsed / duplicate / error) into one discriminated union, so callers
// never touch status codes.
export async function uploadTorrent(file: File): Promise<TorrentUploadResponse> {
  try {
    const res = await fetch("/api/torrents", {
      method: "POST",
      headers: { "content-type": "application/x-bittorrent" },
      body: await file.arrayBuffer(),
    });
    const data = (await res.json().catch(() => ({}))) as TorrentUploadBody;

    if (!res.ok || data.ok === false) return { ok: false, error: data.error ?? UPLOAD_FAILED };
    if (data.duplicate) {
      return { ok: true, kind: "duplicate", where: data.duplicate, name: data.name ?? "" };
    }
    if (!data.id || !data.magnet) return { ok: false, error: UPLOAD_FAILED };

    return {
      ok: true,
      kind: "parsed",
      id: data.id,
      name: data.name ?? data.id,
      magnet: data.magnet,
      sizeBytes: data.sizeBytes,
    };
  } catch {
    return { ok: false, error: UPLOAD_FAILED };
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/web/api.test.ts`
Expected: PASS, 4 tests.

If the run fails on `File`/`Response` being undefined, add `// @vitest-environment jsdom` as the first line of the test file — the same directive `Downloads.test.tsx` uses.

- [ ] **Step 5: Commit**

```bash
git add src/web/api.ts src/web/api.test.ts
git commit -m "feat(web): add uploadTorrent api helper"
```

---

### Task 5: `UploadTorrentButton` component

**Files:**
- Create: `src/web/components/UploadTorrentButton.tsx`
- Test: `src/web/components/UploadTorrentButton.test.tsx`

**Interfaces:**
- Consumes: `uploadTorrent` / `TorrentUploadResponse` from `../api` (Task 4); `useStore()` from `../store` for `startDownload(input: StartDownloadInput)` and `setNotice(s: string | null)`.
- Produces: `export function UploadTorrentButton(): JSX.Element` — no props. Task 6 renders it.

**Context:** `StartDownloadInput` (`src/web/store.ts:30`) is `{ id, name, magnet, source?, description?, sizeBytes?, seeders?, dir?, makeDefault?, confirmTarget? }`. Passing `confirmTarget: true` makes `App.startDownload` open the folder prompt instead of downloading immediately — that is the whole integration. Never set `source`: an uploaded torrent has no search source.

The file input is hidden and clicked programmatically so the visible control is a normal `ghost-button` like the ones in `Downloads.tsx` and `HelpOverlay.tsx`. Reset `input.value` after each pick so choosing the same file twice fires `change` twice.

- [ ] **Step 1: Write the failing test**

Create `src/web/components/UploadTorrentButton.test.tsx`:

```tsx
// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../../server/state";
import { StoreContext, type Store } from "../store";
import { UploadTorrentButton } from "./UploadTorrentButton";

const uploadTorrent = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ uploadTorrent }));

const state: AppState = {
  config: { downloadDir: "/downloads", downloadDirs: ["/downloads"], trackers: [], maxDownloadKbps: 0, maxUploadKbps: 0 },
  queue: [], seeds: [], history: [],
};

function renderButton() {
  const store = {
    config: state.config, state, view: "browser", setView: vi.fn(), query: "", submitQuery: vi.fn(),
    section: "downloads", setSection: vi.fn(), region: "content", setRegion: vi.fn(),
    captureMode: "none", setCaptureMode: vi.fn(), downloadFocus: null, setDownloadFocus: vi.fn(),
    seedFocus: null, setSeedFocus: vi.fn(), startDownload: vi.fn(), cancelDownload: vi.fn(),
    toggleDownload: vi.fn(), retryFailed: vi.fn(), removeHistory: vi.fn(), clearHistory: vi.fn(),
    copyMagnet: vi.fn(), showError: vi.fn(), notice: null, setNotice: vi.fn(),
  } as unknown as Store;
  const rendered = render(
    <StoreContext.Provider value={store}>
      <UploadTorrentButton />
    </StoreContext.Provider>,
  );
  return { ...rendered, store };
}

function pick(container: HTMLElement): void {
  const input = container.querySelector("input[type=file]") as HTMLInputElement;
  const file = new File([new Uint8Array([1, 2, 3])], "example.torrent");
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
}

afterEach(() => {
  cleanup();
  uploadTorrent.mockReset();
});

describe("UploadTorrentButton", () => {
  it("starts the folder-confirmation flow for a parsed torrent", async () => {
    uploadTorrent.mockResolvedValue({
      ok: true, kind: "parsed", id: "abc", name: "Example",
      magnet: "magnet:?xt=urn:btih:abc", sizeBytes: 16,
    });
    const view = renderButton();

    pick(view.container);

    await waitFor(() => expect(view.store.startDownload).toHaveBeenCalledWith({
      id: "abc", name: "Example", magnet: "magnet:?xt=urn:btih:abc", sizeBytes: 16, confirmTarget: true,
    }));
    expect(view.store.setNotice).not.toHaveBeenCalled();
  });

  it("notices a duplicate and starts nothing", async () => {
    uploadTorrent.mockResolvedValue({ ok: true, kind: "duplicate", where: "seeding", name: "Example" });
    const view = renderButton();

    pick(view.container);

    await waitFor(() => expect(view.store.setNotice).toHaveBeenCalledWith("Already seeding: Example"));
    expect(view.store.startDownload).not.toHaveBeenCalled();
  });

  it("notices an invalid file and starts nothing", async () => {
    uploadTorrent.mockResolvedValue({ ok: false, error: "Not a valid .torrent file" });
    const view = renderButton();

    pick(view.container);

    await waitFor(() => expect(view.store.setNotice).toHaveBeenCalledWith("Not a valid .torrent file"));
    expect(view.store.startDownload).not.toHaveBeenCalled();
  });

  it("opens the file picker when the button is clicked", () => {
    const view = renderButton();
    const input = view.container.querySelector("input[type=file]") as HTMLInputElement;
    const click = vi.spyOn(input, "click");

    fireEvent.click(view.getByRole("button", { name: /\.torrent/ }));

    expect(click).toHaveBeenCalledOnce();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/web/components/UploadTorrentButton.test.tsx`
Expected: FAIL — cannot resolve `./UploadTorrentButton`.

- [ ] **Step 3: Write the implementation**

Create `src/web/components/UploadTorrentButton.tsx`:

```tsx
import { useRef, useState, type ChangeEvent } from "react";
import { uploadTorrent, type TorrentUploadResponse } from "../api";
import { useStore } from "../store";

const DUPLICATE_NOTICE: Record<"queue" | "seeding" | "history", string> = {
  queue: "Already downloading",
  seeding: "Already seeding",
  history: "Already downloaded",
};

export function UploadTorrentButton() {
  const { startDownload, setNotice } = useStore();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const apply = (result: TorrentUploadResponse): void => {
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    if (result.kind === "duplicate") {
      setNotice(`${DUPLICATE_NOTICE[result.where]}: ${result.name}`);
      return;
    }
    // Hand off to the same path a search result takes: the folder prompt opens,
    // and confirming it posts /api/downloads.
    startDownload({
      id: result.id,
      name: result.name,
      magnet: result.magnet,
      sizeBytes: result.sizeBytes,
      confirmTarget: true,
    });
  };

  const onPick = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    // Clear the value so re-picking the same file fires change again.
    event.target.value = "";
    if (!file) return;
    setBusy(true);
    void uploadTorrent(file).then(apply).finally(() => setBusy(false));
  };

  return <>
    <input
      accept=".torrent,application/x-bittorrent"
      className="visually-hidden"
      onChange={onPick}
      ref={input}
      tabIndex={-1}
      type="file"
    />
    <button
      className="ghost-button"
      disabled={busy}
      onClick={() => input.current?.click()}
      type="button"
    >
      ⬆ .torrent
    </button>
  </>;
}
```

- [ ] **Step 4: Add the hidden-input style**

Append to `src/web/theme.css` if `.visually-hidden` is not already defined there (check first with `grep -n "visually-hidden" src/web/theme.css`):

```css
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run src/web/components/UploadTorrentButton.test.tsx`
Expected: PASS, 4 tests.

- [ ] **Step 6: Typecheck and commit**

```bash
npm run typecheck
git add src/web/components/UploadTorrentButton.tsx src/web/components/UploadTorrentButton.test.tsx src/web/theme.css
git commit -m "feat(web): add upload .torrent button component"
```

---

### Task 6: Mount the button in the Downloads panel header

**Files:**
- Modify: `src/web/components/Panel.tsx`
- Modify: `src/web/components/Downloads.tsx` (~line 118)
- Modify: `src/web/theme.css`
- Test: `src/web/components/Downloads.test.tsx`

**Interfaces:**
- Consumes: `UploadTorrentButton` from `./UploadTorrentButton` (Task 5).
- Produces: `Panel` gains one optional prop — `action?: ReactNode` — available to every other panel later.

**Context:** The panel title is an ASCII box rule whose trailing `─` fill is computed from the label length (`Panel.tsx:16`). Putting a button inside that line would break the box, so `action` renders as a right-aligned row at the top of the panel body instead — visually the panel header, structurally below the rule.

`Downloads.test.tsx` renders `Downloads` inside a `StoreContext.Provider`, so the mounted button pulls a mocked `startDownload` from that same store. Mock `../api` in the Downloads test to keep it from hitting `fetch`.

- [ ] **Step 1: Write the failing test**

Add to `src/web/components/Downloads.test.tsx`, inside `describe("Downloads", ...)`:

```tsx
  it("offers the upload .torrent button in the panel header", () => {
    const view = renderDownloads();

    expect(view.getByRole("button", { name: /\.torrent/ })).toBeTruthy();
  });
```

And at the top of the file, below the existing imports:

```tsx
vi.mock("../api", () => ({ uploadTorrent: vi.fn() }));
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/web/components/Downloads.test.tsx -t "upload"`
Expected: FAIL — "Unable to find an accessible element with the role button and name /\.torrent/".

- [ ] **Step 3: Add the `action` slot to Panel**

In `src/web/components/Panel.tsx`, add `action?: ReactNode;` to `PanelProps`, destructure it, and render it at the top of the panel body:

```tsx
interface PanelProps {
  title: string;
  width: number;
  focused?: boolean;
  count?: string;
  height?: number;
  action?: ReactNode;
  children: ReactNode;
}

export function Panel({ title, width, focused, count, height, action, children }: PanelProps) {
```

Then replace the body div:

```tsx
      <div className="col panel-body px">
        {action ? <div className="row panel-action-row">{action}</div> : null}
        {children}
      </div>
```

- [ ] **Step 4: Style the action row**

Append to `src/web/theme.css`:

```css
.panel-action-row {
  justify-content: flex-end;
}
```

- [ ] **Step 5: Mount the button in Downloads**

In `src/web/components/Downloads.tsx`, add the import beside the other component imports:

```tsx
import { UploadTorrentButton } from "./UploadTorrentButton";
```

and pass it to the panel (~line 118):

```tsx
    <Panel
      title="downloads"
      width={WIDTH}
      focused={focused}
      count={active.length ? `(${active.length})` : undefined}
      action={<UploadTorrentButton />}
    >
```

- [ ] **Step 6: Run the Downloads suite**

Run: `npx vitest run src/web/components/Downloads.test.tsx`
Expected: PASS, whole file. The pre-existing keyboard tests must still pass — the button is not focusable-into by the row cursor and the hidden input carries `tabIndex={-1}`.

- [ ] **Step 7: Run everything**

Run: `npm run typecheck && npx vitest run`
Expected: full suite PASS.

- [ ] **Step 8: Commit**

```bash
git add src/web/components/Panel.tsx src/web/components/Downloads.tsx src/web/components/Downloads.test.tsx src/web/theme.css
git commit -m "feat(web): mount upload .torrent button in the downloads panel"
```

---

## Manual verification

After Task 6, run the app (`npm run build && npm start`), open the Downloads view, and:

1. Click `⬆ .torrent`, pick a real `.torrent` file → the folder prompt appears → confirm → the torrent appears in the downloads list and starts.
2. Click it again with the same file → notice reads `Already downloading: <name>`, no prompt.
3. Pick any non-torrent file (rename a `.txt` to `.torrent` to get past the picker filter) → notice reads `Not a valid .torrent file`.
