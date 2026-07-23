import { describe, expect, it } from "vitest";
import { resolveDownloadPaths } from "./paths";

describe("resolveDownloadPaths", () => {
  it("prepends a POSIX base and derives a multi-file root", () => {
    expect(
      resolveDownloadPaths("/downloads", [
        "Movie/Movie.mkv",
        "Movie/Subtitles/en.srt",
      ]),
    ).toEqual({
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
    expect(resolveDownloadPaths("/downloads", ["one.mkv", "two.srt"]).rootPath).toBe(
      "/downloads",
    );
  });

  it("normalizes Windows drive paths independent of the test host", () => {
    expect(resolveDownloadPaths("C:\\Media", ["Movie/Movie.mkv"]).filePaths).toEqual([
      "C:\\Media\\Movie\\Movie.mkv",
    ]);
  });

  it("returns unavailable metadata for an empty file list", () => {
    expect(resolveDownloadPaths("/downloads", [])).toEqual({});
  });
});
