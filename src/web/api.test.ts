// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { post, uploadTorrent } from "./api";

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("post", () => {
  it("posts to the path and reports JSON action failures", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "nope" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(post("/api/config/trackers", { now: true })).resolves.toEqual({
      ok: false,
      error: "nope",
      notice: undefined,
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/config/trackers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ now: true }),
    });
  });

  it("returns the unreachable error when posting fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    await expect(post("/api/config/trackers")).resolves.toEqual({
      ok: false,
      error: "torlink server unreachable",
    });
  });
});

function torrentFile(): File {
  return new File([new Uint8Array([1, 2, 3])], "example.torrent");
}

describe("uploadTorrent", () => {
  it("returns the parsed torrent on success", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      id: "abc",
      name: "Example",
      magnet: "magnet:?xt=urn:btih:abc",
      sizeBytes: 16,
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(uploadTorrent(torrentFile())).resolves.toEqual({
      ok: true,
      kind: "parsed",
      id: "abc",
      name: "Example",
      magnet: "magnet:?xt=urn:btih:abc",
      sizeBytes: 16,
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/torrents", expect.objectContaining({
      method: "POST",
      headers: { "content-type": "application/x-bittorrent" },
    }));
  });

  it("returns a duplicate result", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ ok: true, duplicate: "history", name: "Old" }),
      { status: 200, headers: { "content-type": "application/json" } },
    )));

    await expect(uploadTorrent(torrentFile())).resolves.toEqual({
      ok: true,
      kind: "duplicate",
      where: "history",
      name: "Old",
    });
  });

  it.each([
    [400, "Not a valid .torrent file"],
    [413, "payload too large"],
  ])("preserves the known %s error copy", async (status, error) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ ok: false, error }),
      { status, headers: { "content-type": "application/json" } },
    )));

    await expect(uploadTorrent(torrentFile())).resolves.toEqual({ ok: false, error });
  });

  it("normalizes an unknown error on a known status", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ error: "internal error" }),
      { status: 400, headers: { "content-type": "application/json" } },
    )));

    await expect(uploadTorrent(torrentFile())).resolves.toEqual({
      ok: false,
      error: "Couldn't read that .torrent file.",
    });
  });

  it("normalizes an unexpected server failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ error: "internal error" }),
      { status: 500, headers: { "content-type": "application/json" } },
    )));

    await expect(uploadTorrent(torrentFile())).resolves.toEqual({
      ok: false,
      error: "Couldn't read that .torrent file.",
    });
  });

  it("normalizes a request failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    await expect(uploadTorrent(torrentFile())).resolves.toEqual({
      ok: false,
      error: "Couldn't read that .torrent file.",
    });
  });
});
