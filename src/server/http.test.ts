import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, type ReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { get, ServerResponse, type Server } from "node:http";
import { Buffer } from "node:buffer";
const stateDir = mkdtempSync(join(tmpdir(), "torlink-http-state-"));
process.env.TORLINK_STATE_DIR = stateDir;
const { torrentMetaExists, torrentMetaPath } = await import("../download/persist");
const { default: parseTorrent } = await import("parse-torrent");
const { Core } = await import("./core");
const { createTorlinkServer } = await import("./http");
type CoreInstance = Awaited<ReturnType<typeof Core.boot>>;

const searchHarness = vi.hoisted(() => ({
  mode: "resolve" as "resolve" | "pending" | "deferred",
  calls: [] as string[],
  signals: [] as AbortSignal[],
  releases: [] as Array<() => void>,
}));

const downloadStreams = vi.hoisted(() => [] as ReadStream[]);

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    createReadStream: (...args: Parameters<typeof fs.createReadStream>) => {
      const stream = fs.createReadStream(...args);
      downloadStreams.push(stream);
      return stream;
    },
  };
});

vi.mock("../sources/registry", () => ({
  SOURCES: [{
    id: "yts",
    label: "YTS",
    groups: ["Movies"],
    homepage: "https://example.test",
    search: async (query: string, opts?: { signal?: AbortSignal }) => {
      searchHarness.calls.push(query);
      if (opts?.signal) searchHarness.signals.push(opts.signal);
      const item = {
        infoHash: "http-result",
        name: "HTTP result",
        sizeBytes: 1,
        seeders: 1,
        leechers: 0,
        source: "yts",
        magnet: "magnet:?xt=urn:btih:http-result",
      };
      if (searchHarness.mode === "pending") {
        return await new Promise<never>(() => {});
      }
      if (searchHarness.mode === "deferred") {
        return await new Promise<typeof item[]>((resolve) => {
          searchHarness.releases.push(() => resolve([item]));
        });
      }
      return [item];
    },
  }],
}));

interface Ctx {
  base: string;
  server: Server;
  core: CoreInstance;
  webRoot: string;
}

const ctxs: Ctx[] = [];
const eventStreams: EventStream[] = [];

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

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  searchHarness.mode = "resolve";
  searchHarness.calls.length = 0;
  searchHarness.signals.length = 0;
  searchHarness.releases.length = 0;
  downloadStreams.length = 0;
  for (const stream of eventStreams.splice(0)) await stream.cancel();
  for (const ctx of ctxs.splice(0)) {
    await new Promise((resolve) => ctx.server.close(resolve));
    ctx.core.suspend();
    rmSync(ctx.webRoot, { recursive: true, force: true });
  }
});

afterAll(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

describe("torlink http server", () => {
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

  it("destroys the file stream when a download client aborts", async () => {
    const { base, core, webRoot } = await start();
    const file = join(webRoot, "large.mkv");
    writeFileSync(file, Buffer.alloc(16 * 1024 * 1024));
    core.queue.restoreHistory([{
      id: "aborted-id",
      name: "Aborted",
      sizeBytes: 16 * 1024 * 1024,
      magnet: "magnet:?xt=urn:btih:aborted-id",
      dir: webRoot,
      filePaths: [file],
      completedAt: 1,
    }]);

    await new Promise<void>((resolve, reject) => {
      const request = get(`${base}/download/aborted-id/0`, (response) => {
        response.once("data", () => {
          request.destroy();
          resolve();
        });
      });
      request.once("error", reject);
    });
    await waitForCondition(() => downloadStreams.at(-1)?.destroyed === true);

    expect(downloadStreams.at(-1)?.destroyed).toBe(true);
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

  it("returns 404 for unknown /api routes", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/api/nope`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
  });

  it("serves the SPA", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("torlink");
  });

  it("serves the SPA for extensionless client routes", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/downloads/settings`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("torlink");
  });

  it("returns 404 for unknown paths with a file extension", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/nope.png`);
    expect(res.status).toBe(404);
  });

  it("blocks path traversal out of webRoot", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/assets/..%2f..%2f..%2fetc%2fpasswd`);
    expect(res.status).toBe(404);
  });

  it("returns 404 for malformed percent-encoded static paths", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/assets/%`);
    expect(res.status).toBe(404);
  });

  it("toggles shutdown when done on an in-progress download", async () => {
    const { base, core } = await start();
    const setShutdownWhenDone = vi.spyOn(core.queue, "setShutdownWhenDone");
    const res = await fetch(`${base}/api/downloads/abc%20def/shutdown-when-done`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });

    expect(res.status).toBe(200);
    expect(setShutdownWhenDone).toHaveBeenCalledWith("abc def", true);
  });

  it("validates the shutdown when done body", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/api/downloads/abc/shutdown-when-done`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: "yes" }),
    });

    expect(res.status).toBe(400);
  });

  it("validates download input", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/api/downloads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "x" }),
    });
    expect(res.status).toBe(400);
  });

  it("passes an optional source description to the download queue", async () => {
    const { base, core } = await start();
    const startDownload = vi.spyOn(core, "startDownload").mockResolvedValue({ ok: true, notice: "" });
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

  it("passes explicit download target options to the download queue", async () => {
    const { base, core } = await start();
    const startDownload = vi.spyOn(core, "startDownload").mockResolvedValue({ ok: true, notice: "" });
    await fetch(`${base}/api/downloads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "targeted",
        name: "Targeted",
        magnet: "magnet:?xt=urn:btih:targeted",
        dir: "/downloads/target",
        makeDefault: true,
      }),
    });

    expect(startDownload).toHaveBeenCalledWith(expect.objectContaining({
      id: "targeted",
      name: "Targeted",
      magnet: "magnet:?xt=urn:btih:targeted",
    }), {
      dir: "/downloads/target",
      makeDefault: true,
    });
  });

  it("rejects download bodies larger than 1 MiB", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/api/downloads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "large",
        name: "large",
        magnet: `magnet:?xt=urn:btih:${"0".repeat(40)}`,
        padding: "x".repeat(1024 * 1024),
      }),
    });
    expect(res.status).toBe(413);
  });

  it("parses an uploaded .torrent into a download input", async () => {
    const { base } = await start();
    const pieces = Buffer.alloc(20, 1).toString("binary");
    const info = `d6:lengthi16e4:name8:Uploaded12:piece lengthi16384e6:pieces20:${pieces}e`;
    const bytes = Buffer.from(`d8:announce18:udp://tracker.test4:info${info}e`, "binary");

    const res = await fetch(`${base}/api/torrents`, {
      method: "POST",
      headers: { "content-type": "application/x-bittorrent; charset=binary" },
      body: bytes,
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.name).toBe("Uploaded");
    expect(typeof body.id).toBe("string");
    expect(body.magnet).toContain(`urn:btih:${body.id}`);
    expect(body.sizeBytes).toBe(16);
    expect(readFileSync(torrentMetaPath(body.id))).toEqual(bytes);
  });

  it("rejects a torrent sent with the wrong content type without caching it", async () => {
    const { base } = await start();
    const pieces = Buffer.alloc(20, 3).toString("binary");
    const info = `d6:lengthi16e4:name5:Wrong12:piece lengthi16384e6:pieces20:${pieces}e`;
    const bytes = Buffer.from(`d8:announce18:udp://tracker.test4:info${info}e`, "binary");
    const id = (await parseTorrent(bytes)).infoHash;
    expect(torrentMetaExists(id)).toBe(false);

    const res = await fetch(`${base}/api/torrents`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: bytes,
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Not a valid .torrent file");
    expect(torrentMetaExists(id)).toBe(false);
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
    const bytes = Buffer.from(`d8:announce18:udp://tracker.test4:info${info}e`, "binary");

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

  it("exposes no endpoint that shuts the server down", async () => {
    const ctx = await start();
    const res = await fetch(`${ctx.base}/api/quit`, { method: "POST" });
    expect(res.status).toBe(404);
    const still = await fetch(`${ctx.base}/`);
    expect(still.status).toBe(200);
  });
});

interface SseEvent {
  event: string;
  data: unknown;
}

interface EventStream {
  next: () => Promise<SseEvent>;
  cancel: () => Promise<void>;
}

async function openEventStream(base: string): Promise<EventStream> {
  const res = await fetch(`${base}/api/events`);
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const queued: SseEvent[] = [];
  const decoder = new TextDecoder();
  let buf = "";
  let cancelled = false;
  const stream: EventStream = {
    next: async () => {
      while (queued.length === 0) {
        const { value, done } = await reader.read();
        if (done) throw new Error("SSE stream ended before the next event");
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event && data) queued.push({ event, data: JSON.parse(data) });
        }
      }
      return queued.shift()!;
    },
    cancel: async () => {
      if (cancelled) return;
      cancelled = true;
      await reader.cancel();
    },
  };
  eventStreams.push(stream);
  return stream;
}

async function nextEventLoopTurn(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function waitForCondition(check: () => boolean): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) {
    if (check()) return;
    await nextEventLoopTurn();
  }
  expect(check()).toBe(true);
}

function parseSseText(text: string): SseEvent[] {
  return text
    .split("\n\n")
    .filter((block) => block.includes("event:"))
    .map((block) => ({
      event: /^event: (.*)$/m.exec(block)![1]!,
      data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!),
    }));
}

describe("GET /api/search", () => {
  it("completes a deterministic SSE search", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/api/search?q=http-normal`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(parseSseText(await response.text())).toEqual([
      {
        event: "source",
        data: {
          sourceId: "yts",
          items: [{
            infoHash: "http-result",
            name: "HTTP result",
            sizeBytes: 1,
            seeders: 1,
            leechers: 0,
            source: "yts",
            magnet: "magnet:?xt=urn:btih:http-result",
          }],
        },
      },
      { event: "done", data: {} },
    ]);
    expect(searchHarness.calls).toEqual(["http-normal"]);
  });

  it("aborts and removes response listeners after client disconnect", async () => {
    searchHarness.mode = "pending";
    const { base, server } = await start();
    let response: ServerResponse | undefined;
    server.on("request", (req, res) => {
      if (req.url?.startsWith("/api/search")) response = res;
    });
    const clientResponse = await fetch(`${base}/api/search?q=http-disconnect`);
    try {
      expect(response).toBeDefined();
      expect(response!.listenerCount("close")).toBeGreaterThan(0);
      expect(response!.listenerCount("error")).toBeGreaterThan(0);
    } finally {
      await clientResponse.body!.cancel();
      await waitForCondition(() => searchHarness.signals[0]?.aborted === true);
    }
    await waitForCondition(() =>
      response!.listenerCount("close") === 0 && response!.listenerCount("error") === 0,
    );

    expect(searchHarness.signals[0]!.aborted).toBe(true);
  });

  it("cleans up idempotently on response error followed by close", async () => {
    searchHarness.mode = "pending";
    const { base, server } = await start();
    let response: ServerResponse | undefined;
    server.on("request", (req, res) => {
      if (req.url?.startsWith("/api/search")) response = res;
    });
    const clientResponse = await fetch(`${base}/api/search?q=http-error`);

    expect(response).toBeDefined();
    let emittedError: unknown;
    try {
      response!.emit("error", new Error("test search response error"));
    } catch (error: unknown) {
      emittedError = error;
    } finally {
      response!.emit("close");
      await clientResponse.body!.cancel().catch(() => {});
      await waitForCondition(() => searchHarness.signals[0]?.aborted === true);
    }

    expect(emittedError).toBeUndefined();
    expect(response!.listenerCount("close")).toBe(0);
    expect(response!.listenerCount("error")).toBe(0);
  });

  it("observes a terminal SSE failure after headers start", async () => {
    searchHarness.mode = "deferred";
    const { base, server } = await start();
    let response: ServerResponse | undefined;
    server.on("request", (req, res) => {
      if (req.url?.startsWith("/api/search")) response = res;
    });
    const clientResponse = await fetch(`${base}/api/search?q=http-write-error`);
    expect(response).toBeDefined();
    const destroy = vi.spyOn(response!, "destroy");
    response!.write = () => { throw new Error("test terminal SSE write failure"); };

    try {
      searchHarness.releases[0]!();
      await waitForCondition(() => destroy.mock.calls.length > 0);

      expect(response!.listenerCount("close")).toBe(0);
      expect(response!.listenerCount("error")).toBe(0);
      await expect(clientResponse.text()).rejects.toThrow();
    } finally {
      if (!response!.destroyed) response!.destroy();
    }
  });
});

describe("GET /api/events", () => {
  it("sends an initial state snapshot and pushes on updates", async () => {
    const { base, core } = await start();
    core.config = { ...core.config, maxDownloadKbps: 0 };
    const stream = await openEventStream(base);
    const initial = await stream.next();
    core.config = { ...core.config, maxDownloadKbps: 123 };
    core.emit("update");
    const updated = await stream.next();

    expect(initial.event).toBe("state");
    const first = initial.data as { config: { maxDownloadKbps: number } };
    expect(first.config.maxDownloadKbps).toBe(0);
    const second = updated.data as { config: { maxDownloadKbps: number } };
    expect(second.config.maxDownloadKbps).toBe(123);
  });

  it("forwards completed events immediately", async () => {
    const { base, core } = await start();
    const stream = await openEventStream(base);
    await stream.next();

    core.emit("completed", "ubuntu.iso");

    await expect(stream.next()).resolves.toEqual({
      event: "completed",
      data: { name: "ubuntu.iso" },
    });
  });

  it("coalesces rapid updates into one trailing snapshot of the latest state", async () => {
    const { base, core } = await start();
    core.config = { ...core.config, maxDownloadKbps: 0 };
    const stream = await openEventStream(base);
    await stream.next();

    vi.useFakeTimers();
    for (const maxDownloadKbps of [1, 2, 3]) {
      core.config = { ...core.config, maxDownloadKbps };
      core.emit("update");
    }
    const trailingEvent = stream.next();
    await vi.advanceTimersByTimeAsync(500);
    vi.useRealTimers();

    const event = await trailingEvent;
    expect(event.event).toBe("state");
    const state = event.data as { config: { maxDownloadKbps: number } };
    expect(state.config.maxDownloadKbps).toBe(3);

    let extraEventSettled = false;
    const extraEvent = stream.next().then(
      () => { extraEventSettled = true; },
      () => { extraEventSettled = true; },
    );
    await nextEventLoopTurn();
    await nextEventLoopTurn();
    expect(extraEventSettled).toBe(false);
    await stream.cancel();
    await extraEvent;
  });

  it("removes Core listeners after client cancellation", async () => {
    const { base, core } = await start();
    const updateListeners = core.listenerCount("update");
    const completedListeners = core.listenerCount("completed");
    const stream = await openEventStream(base);
    await stream.next();
    expect(core.listenerCount("update")).toBe(updateListeners + 1);
    expect(core.listenerCount("completed")).toBe(completedListeners + 1);

    core.emit("update");
    await stream.cancel();
    await waitForCondition(() =>
      core.listenerCount("update") === updateListeners
      && core.listenerCount("completed") === completedListeners,
    );

    expect(core.listenerCount("update")).toBe(updateListeners);
    expect(core.listenerCount("completed")).toBe(completedListeners);
  });

  it("registers response error cleanup before the initial SSE write", async () => {
    const originalWrite = ServerResponse.prototype.write;
    let errorListenersAtFirstWrite: number | undefined;
    const write = vi.spyOn(ServerResponse.prototype, "write").mockImplementation(function (
      this: ServerResponse,
      ...args: Parameters<typeof originalWrite>
    ) {
      errorListenersAtFirstWrite ??= this.listenerCount("error");
      return Reflect.apply(originalWrite, this, args) as boolean;
    });
    try {
      const { base } = await start();
      const stream = await openEventStream(base);
      await stream.next();
      expect(errorListenersAtFirstWrite).toBeGreaterThan(0);
    } finally {
      write.mockRestore();
    }
  });

  it("cleans up idempotently on response error followed by close", async () => {
    const { base, core, server } = await start();
    const updateListeners = core.listenerCount("update");
    const completedListeners = core.listenerCount("completed");
    let response: ServerResponse | undefined;
    server.on("request", (req, res) => {
      if (req.url?.startsWith("/api/events")) response = res;
    });
    const stream = await openEventStream(base);
    await stream.next();

    expect(response).toBeDefined();
    expect(() => response!.emit("error", new Error("test response error"))).not.toThrow();
    response!.emit("close");
    await waitForCondition(() =>
      core.listenerCount("update") === updateListeners
      && core.listenerCount("completed") === completedListeners,
    );

    expect(core.listenerCount("update")).toBe(updateListeners);
    expect(core.listenerCount("completed")).toBe(completedListeners);
  });
});

describe("action routes", () => {
  it("download lifecycle routes are tolerant of unknown ids", async () => {
    const { base } = await start();
    for (const action of ["pause", "resume", "cancel", "retry"]) {
      const res = await fetch(`${base}/api/downloads/nope/${action}`, {
        method: "POST",
      });
      expect(res.status).toBe(200);
    }
  });

  it("throttle route validates direction and applies", async () => {
    const { base, core } = await start();
    const bad = await fetch(`${base}/api/config/throttle`, {
      method: "POST",
      body: JSON.stringify({ direction: "sideways", value: "5" }),
    });
    expect(bad.status).toBe(400);
    const ok = await fetch(`${base}/api/config/throttle`, {
      method: "POST",
      body: JSON.stringify({ direction: "download", value: "250" }),
    });
    expect(ok.status).toBe(200);
    expect((await ok.json() as { notice: string }).notice).toBe("Throttle: ↓ 250 KB/s");
    expect(core.config.maxDownloadKbps).toBe(250);
  });

  it("trackers and folder routes round-trip through Core", async () => {
    const { base, core } = await start();
    const t = await fetch(`${base}/api/config/trackers`, {
      method: "POST",
      body: JSON.stringify({ urls: ["udp://x:1"] }),
    });
    expect((await t.json() as { notice: string }).notice).toBe("Saved 1 tracker.");
    const f = await fetch(`${base}/api/config/folder`, {
      method: "POST",
      body: JSON.stringify({ action: "remove", dir: core.config.downloadDir }),
    });
    expect((await f.json() as { notice: string }).notice).toBe("Can't remove the active folder.");
  });

  it("seed resume 404s for an id with no history", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/api/seeds/nope/resume`, { method: "POST" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "unknown id" });
  });

  it("last-route stores a valid path and rejects a bad one", async () => {
    const { base, core } = await start();
    const ok = await fetch(`${base}/api/last-route`, {
      method: "POST",
      body: JSON.stringify({ path: "/all?q=ubuntu" }),
    });
    expect(ok.status).toBe(200);
    expect(core.config.lastRoute).toBe("/all?q=ubuntu");

    const bad = await fetch(`${base}/api/last-route`, {
      method: "POST",
      body: JSON.stringify({ path: "http://evil/x" }),
    });
    expect(bad.status).toBe(400);
    expect(core.config.lastRoute).toBe("/all?q=ubuntu");
  });
});
