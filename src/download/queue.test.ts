import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it, expect, vi } from "vitest";
import type { AddHandlers } from "./engine";
import type { HistoryItem } from "./history";

const stateDir = mkdtempSync(join(tmpdir(), "torlink-queue-state-"));
process.env.TORLINK_STATE_DIR = stateDir;
const { saveQueue } = await import("./persist");
const { saveHistory } = await import("./history");
const { DownloadQueue, strayDownload, kbpsToBytes } = await import("./queue");

afterAll(async () => {
  await Promise.all([saveQueue([]), saveHistory([])]);
  rmSync(stateDir, { recursive: true, force: true });
});

const engine = vi.hoisted(() => ({
  handlers: undefined as AddHandlers | undefined,
  adds: [] as Array<{ id: string; source: string; dir: string }>,
  announces: [] as Array<string[] | undefined>,
  wholes: [] as Array<number[] | undefined>,
}));

vi.mock("./engine", () => ({
  message: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  TorrentEngine: class {
    add(
      id: string,
      source: string,
      dir: string,
      handlers: AddHandlers,
      announce?: string[],
      whole?: number[],
    ): void {
      engine.handlers = handlers;
      engine.adds.push({ id, source, dir });
      engine.announces.push(announce);
      engine.wholes.push(whole);
    }

    setLimits(): void {}
    stats(): null {
      return null;
    }
    remove(): void {}
    destroy(): void {}
  },
}));

const convert = vi.hoisted(() => {
  const state = {
    fail: false,
    calls: [] as string[],
    gate: Promise.resolve(),
    release: () => {},
  };
  return state;
});

vi.mock("./convert", async (importOriginal) => {
  const real = await importOriginal<typeof import("./convert")>();
  return {
    ...real,
    findTools: async () => ({ ffmpeg: "ffmpeg", ffprobe: "ffprobe", videoEncoder: "libx264" }),
    killConversions: () => {},
    convertToMp4: async (_tools: unknown, input: string) => {
      convert.calls.push(input);
      let open!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      convert.release = open;
      await gate;
      if (convert.fail) throw new Error("boom");
      return real.mp4PathFor(input);
    },
  };
});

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
  it("persists exact completed download locations from torrent metadata", async () => {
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
      filePaths: ["Movie/Movie.mp4", "Movie/Subtitles/en.srt"],
    });
    engine.handlers?.onDone?.();

    // An .mp4 is probed first (completion is async); this one doesn't exist on disk, so it passes.
    await vi.waitFor(() => expect(q.getHistory()[0]).toBeDefined());
    expect(q.getHistory()[0]).toMatchObject({
      description: "Source description",
      rootPath: "/downloads/Movie",
      filePaths: [
        "/downloads/Movie/Movie.mp4",
        "/downloads/Movie/Subtitles/en.srt",
      ],
    });
    q.suspend();
  });
});

describe("DownloadQueue mp4 conversion", () => {
  function finishDownload(q: InstanceType<typeof DownloadQueue>, id: string): void {
    q.add({ id, name: id, magnet: `magnet:?xt=urn:btih:${id}` }, "/downloads");
    engine.handlers?.onMetadata?.({
      name: "Show",
      total: 10,
      files: 3,
      filePaths: ["Show/E01.mkv", "Show/E02.mp4", "Show/info.nfo"],
    });
    engine.handlers?.onDone?.();
  }

  it("converts non-mp4 videos, points history at the .mp4 and stops seeding", async () => {
    convert.fail = false;
    convert.calls = [];
    const q = new DownloadQueue();
    finishDownload(q, "show1");
    await vi.waitFor(() => expect(q.getItems()[0]?.status).toBe("converting"));
    expect(q.activeCount).toBe(1); // keeps /api/busy true so the server stays awake
    convert.release();
    await vi.waitFor(() => expect(q.getHistory()[0]?.id).toBe("show1"));
    expect(convert.calls).toEqual(["/downloads/Show/E01.mkv"]);
    expect(q.getHistory()[0]?.filePaths).toEqual([
      "/downloads/Show/E01.mp4",
      "/downloads/Show/E02.mp4",
      "/downloads/Show/info.nfo",
    ]);
    expect(q.getItems()).toEqual([]);
    expect(q.getSeed("show1")).toBeUndefined();
    q.suspend();
  });

  it("keeps the original and seeds it when conversion fails", async () => {
    convert.fail = true;
    convert.calls = [];
    const q = new DownloadQueue();
    finishDownload(q, "show2");
    await vi.waitFor(() => expect(q.getItems()[0]?.status).toBe("converting"));
    convert.release();
    await vi.waitFor(() => expect(q.getHistory()[0]?.id).toBe("show2"));
    expect(q.getHistory()[0]?.filePaths?.[0]).toBe("/downloads/Show/E01.mkv");
    expect(q.getSeed("show2")?.status).toBe("seeding");
    q.suspend();
  });
});

describe("DownloadQueue TV naming fix", () => {
  it("cleans a scene-release folder name on disk, updates history, and stops seeding", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torlink-tvname-"));
    const top = "www.SceneTime.com - Puffin.Rock.S01E01.1080p.WEB.x264-MEMENTO";
    mkdirSync(join(dir, top), { recursive: true });
    writeFileSync(join(dir, top, "puffin.rock.s01e01.1080p.web.x264-memento.nfo"), "x");

    const q = new DownloadQueue();
    q.add({ id: "pr1", name: top, magnet: "magnet:?xt=urn:btih:pr1" }, dir);
    engine.handlers?.onMetadata?.({
      name: top,
      total: 10,
      files: 1,
      filePaths: [`${top}/puffin.rock.s01e01.1080p.web.x264-memento.nfo`],
    });
    engine.handlers?.onDone?.();

    await vi.waitFor(() => expect(q.getHistory()[0]?.id).toBe("pr1"));
    expect(existsSync(join(dir, "Puffin Rock"))).toBe(true);
    expect(existsSync(join(dir, top))).toBe(false);
    expect(q.getHistory()[0]?.name).toBe("Puffin Rock");
    expect(q.getHistory()[0]?.filePaths).toEqual([
      join(dir, "Puffin Rock", "Season 1", "puffin.rock.s01e01.1080p.web.x264-memento.nfo"),
    ]);
    // Renamed away from the folder the torrent declared, so it can no longer verify and seed it.
    expect(q.getSeed("pr1")).toBeUndefined();

    rmSync(dir, { recursive: true, force: true });
    q.suspend();
  });

  it("files a folder torrent's new episode into the existing show folder and records where it went", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torlink-tvname-merge-"));
    const season = join(dir, "Puffin Rock (2015)", "Season 1");
    mkdirSync(season, { recursive: true });
    writeFileSync(join(season, "info.nfo"), "old");
    const top = "www.SceneTime.com - Puffin.Rock.S01E02.1080p.WEB.x264-MEMENTO";
    mkdirSync(join(dir, top));
    writeFileSync(join(dir, top, "info.nfo"), "new");

    const q = new DownloadQueue();
    q.add({ id: "pr2", name: top, magnet: "magnet:?xt=urn:btih:pr2" }, dir);
    engine.handlers?.onMetadata?.({ name: top, total: 10, files: 1, filePaths: [`${top}/info.nfo`] });
    engine.handlers?.onDone?.();

    await vi.waitFor(() => expect(q.getHistory()[0]?.id).toBe("pr2"));
    expect(existsSync(join(dir, "Puffin Rock"))).toBe(false);
    expect(existsSync(join(dir, top))).toBe(false);
    expect(q.getHistory()[0]?.filePaths).toEqual([join(season, "info (2).nfo")]);
    expect(existsSync(join(season, "info (2).nfo"))).toBe(true);
    expect(q.getSeed("pr2")).toBeUndefined();

    rmSync(dir, { recursive: true, force: true });
    q.suspend();
  });

  it("moves a loose TV episode with no wrapping folder into Show/Season N and stops seeding", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torlink-tvname-loose-"));
    const file = "Harry.Potter.and.the.Philosophers.Stone.S01E02.1080p.HEVC.x265-MeGusta[EZTVx.to].mp4";
    writeFileSync(join(dir, file), "data");

    const q = new DownloadQueue();
    q.add({ id: "hp1", name: file, magnet: "magnet:?xt=urn:btih:hp1" }, dir);
    engine.handlers?.onMetadata?.({
      name: file,
      total: 10,
      files: 1,
      filePaths: [file],
    });
    engine.handlers?.onDone?.();

    await vi.waitFor(() => expect(q.getHistory()[0]?.id).toBe("hp1"));
    const showDir = join(dir, "Harry Potter and the Philosophers Stone", "Season 1");
    expect(existsSync(join(showDir, file))).toBe(true);
    expect(existsSync(join(dir, file))).toBe(false);
    expect(q.getHistory()[0]?.name).toBe("Harry Potter and the Philosophers Stone");
    expect(q.getHistory()[0]?.filePaths).toEqual([join(showDir, file)]);
    // Moved out from under the torrent's declared layout, so it can no longer verify and seed it.
    expect(q.getSeed("hp1")).toBeUndefined();

    rmSync(dir, { recursive: true, force: true });
    q.suspend();
  });

  it("leaves an already-clean show folder alone and keeps seeding", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torlink-tvname-clean-"));
    mkdirSync(join(dir, "Bluey (2018)"), { recursive: true });
    writeFileSync(join(dir, "Bluey (2018)", "info.nfo"), "x");

    const q = new DownloadQueue();
    q.add({ id: "bl1", name: "Bluey (2018)", magnet: "magnet:?xt=urn:btih:bl1" }, dir);
    engine.handlers?.onMetadata?.({
      name: "Bluey (2018)",
      total: 10,
      files: 1,
      filePaths: ["Bluey (2018)/info.nfo"],
    });
    engine.handlers?.onDone?.();

    await vi.waitFor(() => expect(q.getHistory()[0]?.id).toBe("bl1"));
    expect(existsSync(join(dir, "Bluey (2018)"))).toBe(true);
    expect(q.getSeed("bl1")?.status).toBe("seeding");

    rmSync(dir, { recursive: true, force: true });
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
  // A row merged from several sources carries every source's announce URLs on
  // its magnet. Once the stored .torrent is what reaches webtorrent, that magnet
  // is out of the picture, so the merged trackers have to be passed as announce
  // or the merge is undone on the first resume.
  it("carries the magnet's trackers even when the .torrent is used", () => {
    engine.adds.length = 0;
    engine.announces.length = 0;
    persistHarness.existing.add("merged");
    const magnet = `magnet:?xt=urn:btih:merged&tr=${encodeURIComponent("udp://from-a.test:1337/announce")}&tr=${encodeURIComponent("udp://from-b.test:1337/announce")}`;
    const q = new DownloadQueue();

    q.add({ id: "merged", name: "Merged", magnet }, "/downloads");

    expect(engine.adds.at(-1)?.source).toBe("/meta/merged.torrent");
    expect(engine.announces.at(-1)).toEqual(
      expect.arrayContaining(["udp://from-a.test:1337/announce", "udp://from-b.test:1337/announce"]),
    );
    persistHarness.existing.delete("merged");
    q.suspend();
  });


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

describe("DownloadQueue unchanged-file recheck skip", () => {
  it("hands a seed's stored fileTimes to the engine on startSeeding", () => {
    engine.wholes.length = 0;
    const q = new DownloadQueue();
    q.startSeeding(h({ id: "verified", fileTimes: [111, 222] }));
    expect(engine.wholes.at(-1)).toEqual([111, 222]);
    q.suspend();
  });

  it("asks for a fresh check when no fileTimes are on record", () => {
    engine.wholes.length = 0;
    const q = new DownloadQueue();
    q.startSeeding(h({ id: "unverified" }));
    expect(engine.wholes.at(-1)).toBeUndefined();
    q.suspend();
  });

  it("keeps a verified seed's file times with its history entry", () => {
    const q = new DownloadQueue();
    q.restoreHistory([h({ id: "verified" })]);
    q.startSeeding(q.getHistory()[0]!);
    engine.handlers?.onVerified?.([333, 444]);
    expect(q.getHistory().find((item) => item.id === "verified")?.fileTimes).toEqual([333, 444]);
    q.suspend();
  });
});

describe("DownloadQueue stray detection on a restored seed", () => {
  // A restored seed on a fake engine that reports a large torrent mid-check
  // until a test moves it along. It shows download speed even mid-check, the
  // worst case for the detector.
  function restoredSeed(id: string) {
    const q = new DownloadQueue();
    const engine = (
      q as unknown as {
        engine: {
          add: (id: string, source: string, dir: string, handlers: AddHandlers) => void;
          stats: (id: string) => unknown;
          remove: (id: string) => void;
        };
      }
    ).engine;
    let handlers: AddHandlers = {};
    let stats = {
      progress: 0.3,
      downloaded: 0,
      total: 24e9,
      speed: 2e6,
      uploadSpeed: 0,
      uploaded: 0,
      peers: 3,
      timeRemaining: Infinity,
      name: "",
    };
    const removed: string[] = [];
    engine.add = (_id, _source, _dir, given) => {
      handlers = given;
    };
    engine.stats = () => stats;
    engine.remove = (gone) => removed.push(gone);
    q.restoreHistory([h({ id })]);
    q.startSeeding(h({ id }));
    return {
      q,
      removed,
      handlers: () => handlers,
      report: (next: Partial<typeof stats>) => {
        stats = { ...stats, ...next };
      },
    };
  }

  it("leaves a seed alone for as long as webtorrent is still checking it", async () => {
    vi.useFakeTimers();
    try {
      const seed = restoredSeed("check1");
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(seed.q.getSeed("check1")?.status).toBe("seeding");
      expect(seed.removed).toEqual([]);
      seed.q.suspend();
    } finally {
      vi.useRealTimers();
    }
  });

  it("flags a seed still pulling data once the check is done and the grace has run out", async () => {
    vi.useFakeTimers();
    try {
      const seed = restoredSeed("check2");
      await vi.advanceTimersByTimeAsync(60_000);
      seed.handlers().onReady?.();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(seed.q.getSeed("check2")?.status).toBe("seeding");
      await vi.advanceTimersByTimeAsync(3_000);
      expect(seed.q.getSeed("check2")?.status).toBe("missing");
      expect(seed.removed).toEqual(["check2"]);
      seed.q.suspend();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps seeding when the check finds every piece on disk", async () => {
    vi.useFakeTimers();
    try {
      const seed = restoredSeed("check3");
      await vi.advanceTimersByTimeAsync(90_000);
      seed.report({ progress: 1, speed: 0 });
      seed.handlers().onReady?.();
      seed.handlers().onDone?.();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(seed.q.getSeed("check3")?.status).toBe("seeding");
      expect(seed.removed).toEqual([]);
      seed.q.suspend();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rides out a quick repair of pieces that failed a long check", async () => {
    vi.useFakeTimers();
    try {
      const seed = restoredSeed("check4");
      // The real sequence: nothing downloads during the check, then the pieces
      // that failed it are fetched the moment it ends.
      seed.report({ speed: 0 });
      await vi.advanceTimersByTimeAsync(60_000);
      seed.report({ progress: 0.999, speed: 2e6 });
      seed.handlers().onReady?.();
      await vi.advanceTimersByTimeAsync(3_000);
      seed.report({ progress: 1, speed: 0 });
      seed.handlers().onDone?.();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(seed.q.getSeed("check4")?.status).toBe("seeding");
      expect(seed.removed).toEqual([]);
      seed.q.suspend();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("DownloadQueue error resilience on boot", () => {
  it("restore() marks item failed if engine.add throws synchronously", () => {
    const q = new DownloadQueue();
    // Spy on internal engine to force synchronous throw when add is called
    const fakeEngine = (q as unknown as { engine: { add: () => void } }).engine;
    fakeEngine.add = () => {
      throw new Error("Disk error during add");
    };

    expect(() =>
      q.restore([
        {
          id: "err1",
          name: "Broken Download",
          source: undefined,
          magnet: "magnet:?xt=urn:btih:1111111111111111111111111111111111111111",
          dir: "/downloads",
          status: "downloading",
          progress: 0,
          totalBytes: 100,
          downloadedBytes: 0,
          speed: 0,
          peers: 0,
          addedAt: Date.now(),
        },
      ])
    ).not.toThrow();

    const errItem = q.getItems().find((i) => i.id === "err1");
    expect(errItem?.status).toBe("failed");
    expect(errItem?.error).toContain("Disk error during add");
    q.suspend();
  });

  it("restoreSeeds() marks seed paused if engine.add throws synchronously", () => {
    const q = new DownloadQueue();
    q.restoreHistory([h({ id: "h-broken" })]);
    const fakeEngine = (q as unknown as { engine: { add: () => void } }).engine;
    fakeEngine.add = () => {
      throw new Error("Chunk store init failed");
    };

    expect(() =>
      q.restoreSeeds([{ id: "h-broken", status: "seeding" }])
    ).not.toThrow();

    expect(q.getSeed("h-broken")?.status).toBe("paused");
    q.suspend();
  });
});
