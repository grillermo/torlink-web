import { describe, it, expect, vi } from "vitest";
import { DownloadQueue, strayDownload, kbpsToBytes } from "./queue";
import type { AddHandlers } from "./engine";
import type { HistoryItem } from "./history";

const engine = vi.hoisted(() => ({
  handlers: undefined as AddHandlers | undefined,
}));

vi.mock("./engine", () => ({
  TorrentEngine: class {
    add(
      _id: string,
      _source: string,
      _dir: string,
      handlers: AddHandlers,
    ): void {
      engine.handlers = handlers;
    }

    setLimits(): void {}
    stats(): null {
      return null;
    }
    remove(): void {}
    destroy(): void {}
  },
}));

function h(over: Partial<HistoryItem> = {}): HistoryItem {
  return {
    id: "h1",
    name: "Some Download",
    magnet: "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
    dir: "/downloads",
    sizeBytes: 100,
    completedAt: 1,
    ...over,
  };
}

describe("DownloadQueue seeding", () => {
  it("refuses to seed an entry with no magnet (the only synchronous guard)", () => {
    const q = new DownloadQueue();
    q.startSeeding(h({ id: "h2", magnet: "" }));
    expect(q.getSeed("h2")?.status).toBe("missing");
    expect(q.seedingCount).toBe(0);
    q.suspend();
  });

  it("persistSync flushes every state file without touching the engine", () => {
    const q = new DownloadQueue();
    q.restoreHistory([h({ id: "h3" })]);
    // No engine work, so this never spins up webtorrent and never throws even
    // with a populated history.
    expect(() => q.persistSync()).not.toThrow();
  });

  it("restores a paused seed as paused and does not auto-start it", () => {
    const q = new DownloadQueue();
    q.restoreHistory([h({ id: "h4" })]);
    // A deliberately paused seed must come back paused (visible), not seeding,
    // and without spinning up the engine.
    q.restoreSeeds([{ id: "h4", status: "paused" }]);
    expect(q.getSeed("h4")?.status).toBe("paused");
    expect(q.seedingCount).toBe(0);
    q.suspend();
  });
});

describe("DownloadQueue history", () => {
  it("persists exact completed download locations from torrent metadata", () => {
    const q = new DownloadQueue();
    q.add(
      {
        id: "movie",
        name: "Search result title",
        description: "Source description",
        magnet: "magnet:?xt=urn:btih:movie",
      },
      "/downloads",
    );

    engine.handlers?.onMetadata?.({
      name: "Movie",
      total: 123,
      files: 2,
      filePaths: ["Movie/Movie.mkv", "Movie/Subtitles/en.srt"],
    });
    engine.handlers?.onDone?.();

    expect(q.getHistory()[0]).toMatchObject({
      description: "Source description",
      rootPath: "/downloads/Movie",
      filePaths: [
        "/downloads/Movie/Movie.mkv",
        "/downloads/Movie/Subtitles/en.srt",
      ],
    });
    q.suspend();
  });
});

describe("kbpsToBytes", () => {
  it("maps 0 (unlimited) to -1", () => {
    expect(kbpsToBytes(0)).toBe(-1);
  });

  it("maps a negative rate to -1 (unlimited)", () => {
    expect(kbpsToBytes(-3)).toBe(-1);
  });

  it("converts KB/s to bytes/sec with a 1024 factor", () => {
    expect(kbpsToBytes(1500)).toBe(1536000);
  });
});

describe("DownloadQueue.setThrottle", () => {
  it("accepts rates without spinning up the engine", () => {
    const q = new DownloadQueue();
    // No torrents added, so this only records limits — it must not construct
    // webtorrent or throw.
    expect(() => q.setThrottle(1500, 0)).not.toThrow();
    q.suspend();
  });
});

describe("strayDownload (missing-file safety-net)", () => {
  it("ignores a present file being verified (disk read, no network speed)", () => {
    // Large file mid-verify: progress < 1 but network speed is 0.
    expect(strayDownload({ total: 50e9, progress: 0.4, speed: 0 })).toBe(false);
  });

  it("ignores a complete, healthy seed", () => {
    expect(strayDownload({ total: 8e9, progress: 1, speed: 0 })).toBe(false);
  });

  it("flags a seed that is actually pulling missing data off the network", () => {
    expect(strayDownload({ total: 8e9, progress: 0.2, speed: 2e6 })).toBe(true);
  });

  it("ignores a seed before metadata has arrived (total unknown)", () => {
    expect(strayDownload({ total: 0, progress: 0, speed: 0 })).toBe(false);
  });
});
