import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { TorrentEngine } from "./engine";

type FakeTorrent = EventEmitter & {
  name: string;
  length: number;
  files: { path: string }[];
  torrentFile?: Uint8Array;
  destroy: ReturnType<typeof vi.fn>;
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

    add() {
      webTorrent.torrent = Object.assign(new EventEmitter(), {
        name: "Movie",
        length: 123,
        files: [
          { path: "Movie/Movie.mkv" },
          { path: "Movie/Subtitles/en.srt" },
        ],
        destroy: vi.fn(),
      });
      return webTorrent.torrent;
    }
  }

  return { default: FakeWebTorrent };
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
