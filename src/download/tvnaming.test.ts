import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanShowName,
  commonTopFolder,
  looksLikeTvDownload,
  planTvRename,
  renamedFilePaths,
  renameTvFolder,
} from "./tvnaming";

describe("looksLikeTvDownload", () => {
  it("flags an embedded episode code", () => {
    expect(looksLikeTvDownload("www.SceneTime.com - Puffin.Rock.S01E01.1080p.WEB.x264-MEMENTO")).toBe(true);
  });

  it("flags a cross-style episode code", () => {
    expect(looksLikeTvDownload("Some Show 1x02 Title")).toBe(true);
  });

  it("flags a trailing season suffix", () => {
    expect(looksLikeTvDownload("Daniel Tiger's Neighborhood Season 1")).toBe(true);
  });

  it("leaves an already-clean show name alone", () => {
    expect(looksLikeTvDownload("Bluey (2018)")).toBe(false);
  });

  it("leaves a movie release alone (no season/episode code)", () => {
    expect(looksLikeTvDownload("Alien.1979.1080p.BluRay.x264-GROUP")).toBe(false);
  });
});

describe("cleanShowName", () => {
  it("strips a site prefix and a scene-release episode code", () => {
    expect(cleanShowName("www.SceneTime.com - Puffin.Rock.S01E01.1080p.WEB.x264-MEMENTO")).toBe("Puffin Rock");
  });

  it("strips a trailing season suffix with no episode code present", () => {
    expect(cleanShowName("Daniel Tiger's Neighborhood Season 1")).toBe("Daniel Tiger's Neighborhood");
  });

  it("keeps a year that precedes the junk", () => {
    expect(cleanShowName("The Mandalorian (2019) S01E01 1080p WEB-DL")).toBe("The Mandalorian (2019)");
  });

  it("is idempotent on an already-clean name", () => {
    expect(cleanShowName("Bluey (2018)")).toBe("Bluey (2018)");
  });
});

describe("commonTopFolder", () => {
  it("finds the shared top folder of a multi-file torrent", () => {
    expect(commonTopFolder(["Show/E01.mkv", "Show/Season 1/E02.mkv"])).toBe("Show");
  });

  it("returns null for a loose single file with no wrapping folder", () => {
    expect(commonTopFolder(["Movie.mkv"])).toBeNull();
  });

  it("returns null when files don't share one top folder", () => {
    expect(commonTopFolder(["One/a.mkv", "Two/b.mkv"])).toBeNull();
  });

  it("returns null for an empty list", () => {
    expect(commonTopFolder([])).toBeNull();
  });
});

describe("planTvRename", () => {
  it("plans a rename for a messy TV folder", () => {
    expect(planTvRename(["Daniel Tiger's Neighborhood Season 1/E01.mp4"])).toEqual({
      topName: "Daniel Tiger's Neighborhood Season 1",
      cleanName: "Daniel Tiger's Neighborhood",
    });
  });

  it("returns null for an already-clean show folder", () => {
    expect(planTvRename(["Bluey (2018)/E01.mp4"])).toBeNull();
  });

  it("returns null for a movie (no TV signal at all)", () => {
    expect(planTvRename(["Alien.1979.1080p.BluRay.x264-GROUP/Alien.1979.1080p.BluRay.x264-GROUP.mkv"])).toBeNull();
  });
});

describe("renamedFilePaths", () => {
  it("rewrites every path's leading folder", () => {
    expect(
      renamedFilePaths(["Show Season 1/E01.mkv", "Show Season 1/Season 1/E02.mkv"], "Show Season 1", "Show"),
    ).toEqual(["Show/E01.mkv", "Show/Season 1/E02.mkv"]);
  });
});

describe("renameTvFolder", () => {
  let dir: string;

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("renames the folder in place when the clean name doesn't exist yet", async () => {
    dir = mkdtempSync(join(tmpdir(), "torlink-tvname-"));
    mkdirSync(join(dir, "Puffin.Rock.S01E01-MEMENTO"), { recursive: true });
    writeFileSync(join(dir, "Puffin.Rock.S01E01-MEMENTO", "episode.mkv"), "data");

    await renameTvFolder(dir, "Puffin.Rock.S01E01-MEMENTO", "Puffin Rock");

    expect(existsSync(join(dir, "Puffin.Rock.S01E01-MEMENTO"))).toBe(false);
    expect(readFileSync(join(dir, "Puffin Rock", "episode.mkv"), "utf8")).toBe("data");
  });

  it("merges into an existing clean folder (a second season) instead of failing", async () => {
    dir = mkdtempSync(join(tmpdir(), "torlink-tvname-"));
    mkdirSync(join(dir, "Show", "Season 1"), { recursive: true });
    writeFileSync(join(dir, "Show", "Season 1", "E01.mkv"), "s1");
    mkdirSync(join(dir, "Show.S02E01.MESSY"), { recursive: true });
    writeFileSync(join(dir, "Show.S02E01.MESSY", "E01.mkv"), "s2");

    await renameTvFolder(dir, "Show.S02E01.MESSY", "Show");

    expect(existsSync(join(dir, "Show.S02E01.MESSY"))).toBe(false);
    expect(readFileSync(join(dir, "Show", "Season 1", "E01.mkv"), "utf8")).toBe("s1");
    expect(readFileSync(join(dir, "Show", "E01.mkv"), "utf8")).toBe("s2");
  });

  it("keeps a conflicting same-named file under a merge instead of clobbering it", async () => {
    dir = mkdtempSync(join(tmpdir(), "torlink-tvname-"));
    mkdirSync(join(dir, "Show"), { recursive: true });
    writeFileSync(join(dir, "Show", "E01.mkv"), "original");
    mkdirSync(join(dir, "Show.MESSY"), { recursive: true });
    writeFileSync(join(dir, "Show.MESSY", "E01.mkv"), "incoming");

    await renameTvFolder(dir, "Show.MESSY", "Show");

    expect(readFileSync(join(dir, "Show", "E01.mkv"), "utf8")).toBe("original");
    expect(readFileSync(join(dir, "Show", "E01 (2).mkv"), "utf8")).toBe("incoming");
  });
});
