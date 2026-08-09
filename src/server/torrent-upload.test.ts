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
  return Buffer.from(`d8:announce18:udp://tracker.test4:info${info}e`, "binary");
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
    const expectedId = (await parseTorrent(bytes)).infoHash;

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
    const id = (await parseTorrent(bytes)).infoHash;

    const result = await ingestTorrentFile(bytes, fakeQueue({ has: (candidate) => candidate === id }));

    expect(result).toEqual({ kind: "duplicate", where: "queue", name: "Example File" });
    expect(saved).toEqual([]);
  });

  it("reports a torrent already seeding", async () => {
    const bytes = torrentBytes();
    const id = (await parseTorrent(bytes)).infoHash;

    const result = await ingestTorrentFile(bytes, fakeQueue({ getSeed: () => ({ id }) }));

    expect(result).toEqual({ kind: "duplicate", where: "seeding", name: "Example File" });
  });

  it("reports a torrent already in history", async () => {
    const bytes = torrentBytes();
    const id = (await parseTorrent(bytes)).infoHash;

    const result = await ingestTorrentFile(bytes, fakeQueue({ getHistory: () => [{ id, name: "Old" }] }));

    expect(result).toEqual({ kind: "duplicate", where: "history", name: "Example File" });
  });
});
