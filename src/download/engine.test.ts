import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TorrentEngine } from "./engine";

type FakeTorrent = EventEmitter & {
  name: string;
  length: number;
  files: { path: string }[];
  torrentFile?: Uint8Array;
  destroy: ReturnType<typeof vi.fn>;
  getFileModtimes: ReturnType<typeof vi.fn>;
};

type FakeClient = EventEmitter & {
  throttleDownload: ReturnType<typeof vi.fn>;
  throttleUpload: ReturnType<typeof vi.fn>;
  torrentPort: number;
  destroy: ReturnType<typeof vi.fn>;
};

const webTorrent = vi.hoisted(() => ({
  client: undefined as FakeClient | undefined,
  torrent: undefined as FakeTorrent | undefined,
  // Every add() call in test order, so the serial check queue can be observed:
  // a torrent waiting its turn never reaches this list.
  addCalls: [] as { source: string; opts: Record<string, unknown>; torrent: FakeTorrent }[],
}));

vi.mock("webtorrent", async () => {
  const { EventEmitter } = await import("node:events");

  class FakeWebTorrent extends EventEmitter {
    throttleDownload = vi.fn();
    throttleUpload = vi.fn();
    torrentPort = 6881;
    destroy = vi.fn();

    constructor() {
      super();
      webTorrent.client = this;
    }

    add(source: string, opts: Record<string, unknown> = {}) {
      const torrent = Object.assign(new EventEmitter(), {
        name: "Movie",
        length: 123,
        files: [
          { path: "Movie/Movie.mkv" },
          { path: "Movie/Subtitles/en.srt" },
        ],
        destroy: vi.fn(),
        getFileModtimes: vi.fn((cb: (err: Error | null, times: number[]) => void) => cb(null, [111, 222])),
      });
      webTorrent.torrent = torrent;
      webTorrent.addCalls.push({ source, opts, torrent });
      return torrent;
    }
  }

  return { default: FakeWebTorrent };
});

beforeEach(() => {
  webTorrent.addCalls = [];
});

describe("TorrentEngine throttle limits", () => {
  it("defaults to unlimited (-1) before any client exists", () => {
    const engine = new TorrentEngine();
    expect(engine.currentLimits()).toEqual({ download: -1, upload: -1 });
  });

  it("stores limits without spinning up a client", () => {
    const engine = new TorrentEngine();
    // No torrent added, so this must not construct webtorrent — it only records
    // the rates for the next ensureClient().
    engine.setLimits(1536000, -1);
    expect(engine.currentLimits()).toEqual({ download: 1536000, upload: -1 });
    expect(engine.listenPort()).toBe(null);
  });
});

describe("TorrentEngine metadata", () => {
  it("exposes the exact WebTorrent file paths", () => {
    const engine = new TorrentEngine();
    const onMetadata = vi.fn();

    engine.add("movie", "magnet:?xt=urn:btih:movie", "/downloads", { onMetadata });
    webTorrent.torrent?.emit("metadata");

    expect(onMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        files: 2,
        filePaths: ["Movie/Movie.mkv", "Movie/Subtitles/en.srt"],
      }),
    );
    engine.destroy();
  });

  it("stats(id) ignores getter errors and returns safe defaults", () => {
    const engine = new TorrentEngine();
    const fakeTorrent = new EventEmitter();
    Object.defineProperty(fakeTorrent, "progress", {
      get() {
        throw new Error("Metadata not ready");
      },
    });
    Object.defineProperty(fakeTorrent, "length", {
      get() {
        throw new Error("Metadata not ready");
      },
    });
    // Inject fakeTorrent directly into private torrents map
    (engine as unknown as { torrents: Map<string, unknown> }).torrents.set("bad-id", fakeTorrent);

    const result = engine.stats("bad-id");
    expect(result).not.toBeNull();
    expect(result?.progress).toBe(0);
    expect(result?.total).toBe(0);
    engine.destroy();
  });
});

describe("TorrentEngine ready handler", () => {
  it("calls onReady once webtorrent has checked the pieces on disk", () => {
    const engine = new TorrentEngine();
    const onReady = vi.fn();
    engine.add(
      "test-id",
      "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
      "/downloads",
      { onReady },
    );
    // The queue starts a restored seed's missing-file watch from this, so a
    // dropped listener would leave those seeds unwatched.
    const torrent = (engine as unknown as { torrents: Map<string, EventEmitter> }).torrents.get("test-id");
    expect(onReady).not.toHaveBeenCalled();
    torrent?.emit("ready");
    expect(onReady).toHaveBeenCalledTimes(1);
    engine.destroy();
  });
});

describe("TorrentEngine unchanged-file recheck skip", () => {
  it("hands a seed's whole times to webtorrent as fileModtimes", () => {
    const engine = new TorrentEngine();
    engine.add("seed-a", "/torrents/a.torrent", "/downloads", {}, undefined, [111, 222]);
    expect(webTorrent.addCalls[0]?.opts.fileModtimes).toEqual([111, 222]);
    engine.destroy();
  });

  it("does not pass fileModtimes without a prior verified check", () => {
    const engine = new TorrentEngine();
    engine.add("seed-a", "/torrents/a.torrent", "/downloads", {});
    expect(webTorrent.addCalls[0]?.opts.fileModtimes).toBeUndefined();
    engine.destroy();
  });

  it("checks one seed with whole times at a time; the next attaches once the first is ready", () => {
    const engine = new TorrentEngine();
    engine.add("seed-a", "/torrents/a.torrent", "/downloads", {}, undefined, [1]);
    engine.add("seed-b", "/torrents/b.torrent", "/downloads", {}, undefined, [2]);
    // seed-b waits: its check would stack onto seed-a's, both hashing on this thread.
    expect(webTorrent.addCalls).toHaveLength(1);

    webTorrent.addCalls[0]!.torrent.emit("ready");
    expect(webTorrent.addCalls).toHaveLength(2);
    expect(webTorrent.addCalls[1]?.source).toBe("/torrents/b.torrent");
    engine.destroy();
  });

  it("does not make a magnet-sourced seed hold the turn (nothing to check yet)", () => {
    const engine = new TorrentEngine();
    engine.add("seed-a", "magnet:?xt=urn:btih:a", "/downloads", {}, undefined, [1]);
    // Nothing waited on seed-a, so seed-b attaches immediately too.
    engine.add("seed-b", "/torrents/b.torrent", "/downloads", {}, undefined, [2]);
    expect(webTorrent.addCalls).toHaveLength(2);
    engine.destroy();
  });

  it("calls onVerified with the file times once the torrent reports done", async () => {
    const engine = new TorrentEngine();
    const onVerified = vi.fn();
    engine.add("seed-a", "/torrents/a.torrent", "/downloads", { onVerified });
    webTorrent.addCalls[0]!.torrent.emit("done");
    await vi.waitFor(() => expect(onVerified).toHaveBeenCalledWith([111, 222]));
    engine.destroy();
  });
});
