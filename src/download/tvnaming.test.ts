import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanShowName,
  commonTopFolder,
  fileTvFolder,
  looksLikeTvDownload,
  moveLooseEpisode,
  planLooseEpisodeMove,
  planTvFolder,
  sameShow,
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

describe("cleanShowName on a season pack", () => {
  it("cuts at the season tag", () => {
    expect(cleanShowName("Puffin.Rock.S01.1080p.WEB.x264-GRP")).toBe("Puffin Rock");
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

describe("planTvFolder", () => {
  it("plans a messy TV folder", () => {
    expect(planTvFolder(["Daniel Tiger's Neighborhood Season 1/E01.mp4"])).toEqual({
      topName: "Daniel Tiger's Neighborhood Season 1",
      showName: "Daniel Tiger's Neighborhood",
      mergeOnly: false,
    });
  });

  it("only merges a folder whose name has no episode code but whose files do", () => {
    expect(planTvFolder(["Puffin.Rock.S01.1080p-GRP/Puffin.Rock.S01E05.mkv"])).toEqual({
      topName: "Puffin.Rock.S01.1080p-GRP",
      showName: "Puffin Rock",
      mergeOnly: true,
    });
  });

  it("returns null for a clean show folder with no episode codes", () => {
    expect(planTvFolder(["Bluey (2018)/E01.mp4"])).toBeNull();
  });

  it("returns null for a movie (no TV signal at all)", () => {
    expect(planTvFolder(["Alien.1979.1080p.BluRay.x264-GROUP/Alien.1979.1080p.BluRay.x264-GROUP.mkv"])).toBeNull();
  });
});

describe("sameShow", () => {
  it.each([
    ["Puffin Rock", "Puffin Rock (2015)"],
    ["puffin rock", "Puffin Rock"],
    ["Puffin Rock 2015", "Puffin Rock (2015)"],
    ["Daniel Tigers Neighborhood", "Daniel Tiger's Neighborhood (2012)"],
    ["The Lord of the Rings The Rings of Power", "The Lord of the Rings - The Rings of Power (2022)"],
    ["Space 1999", "Space: 1999 (1975)"],
  ])("matches %s and %s", (a, b) => {
    expect(sameShow(a, b)).toBe(true);
    expect(sameShow(b, a)).toBe(true);
  });

  it.each([
    ["Twin Peaks (2017)", "Twin Peaks (1990)"],
    ["Puffin Rock", "Puffin Rock and the New Friends"],
    ["1923", "1883"],
    ["???", "!!!"],
  ])("keeps %s and %s apart", (a, b) => {
    expect(sameShow(a, b)).toBe(false);
  });
});

describe("planLooseEpisodeMove", () => {
  it("plans a move for a loose TV episode file with no wrapping folder", () => {
    expect(
      planLooseEpisodeMove(["Harry.Potter.and.the.Philosophers.Stone.S01E02.1080p.HEVC.x265-MeGusta[EZTVx.to].mp4"]),
    ).toEqual({
      fileName: "Harry.Potter.and.the.Philosophers.Stone.S01E02.1080p.HEVC.x265-MeGusta[EZTVx.to].mp4",
      showName: "Harry Potter and the Philosophers Stone",
      season: 1,
    });
  });

  it("reads a cross-style episode code's season too", () => {
    expect(planLooseEpisodeMove(["Some.Show.2x05.Title.mkv"])).toEqual({
      fileName: "Some.Show.2x05.Title.mkv",
      showName: "Some Show",
      season: 2,
    });
  });

  it("returns null for a movie file (no season/episode code)", () => {
    expect(planLooseEpisodeMove(["Alien.1979.1080p.BluRay.x264-GROUP.mkv"])).toBeNull();
  });

  it("returns null when there's more than one loose file", () => {
    expect(planLooseEpisodeMove(["Show.S01E01.mkv", "Show.S01E02.mkv"])).toBeNull();
  });

  it("returns null for a file already inside a folder", () => {
    expect(planLooseEpisodeMove(["Show/Show.S01E01.mkv"])).toBeNull();
  });
});

describe("moveLooseEpisode", () => {
  let dir: string;

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("moves a loose episode into Show/Season N and returns its new relative path", async () => {
    dir = mkdtempSync(join(tmpdir(), "torlink-loose-"));
    const file = "Puffin.Rock.S01E01.1080p.WEB.x264-MEMENTO.mkv";
    writeFileSync(join(dir, file), "data");

    const rel = await moveLooseEpisode(dir, { fileName: file, showName: "Puffin Rock", season: 1 });

    expect(rel).toBe("Puffin Rock/Season 1/" + file);
    expect(existsSync(join(dir, "Puffin Rock", "Season 1", file))).toBe(true);
    expect(existsSync(join(dir, file))).toBe(false);
  });

  it("merges into an existing show folder matched case-insensitively, ignoring its year suffix", async () => {
    dir = mkdtempSync(join(tmpdir(), "torlink-loose-"));
    mkdirSync(join(dir, "Puffin Rock (2015)", "Season 1"), { recursive: true });
    writeFileSync(join(dir, "Puffin Rock (2015)", "Season 1", "E01.mkv"), "s1");
    const file = "Puffin.Rock.S02E01.MEMENTO.mkv";
    writeFileSync(join(dir, file), "s2");

    const rel = await moveLooseEpisode(dir, { fileName: file, showName: "puffin rock", season: 2 });

    expect(rel).toBe("Puffin Rock (2015)/Season 2/" + file);
    expect(readFileSync(join(dir, "Puffin Rock (2015)", "Season 1", "E01.mkv"), "utf8")).toBe("s1");
    expect(readFileSync(join(dir, "Puffin Rock (2015)", "Season 2", file), "utf8")).toBe("s2");
  });

  it("keeps a conflicting same-named file under a numbered suffix instead of clobbering it", async () => {
    dir = mkdtempSync(join(tmpdir(), "torlink-loose-"));
    mkdirSync(join(dir, "Show", "Season 1"), { recursive: true });
    writeFileSync(join(dir, "Show", "Season 1", "episode.mkv"), "original");
    writeFileSync(join(dir, "episode.mkv"), "incoming");

    const rel = await moveLooseEpisode(dir, { fileName: "episode.mkv", showName: "Show", season: 1 });

    expect(rel).toBe("Show/Season 1/episode (2).mkv");
    expect(readFileSync(join(dir, "Show", "Season 1", "episode.mkv"), "utf8")).toBe("original");
    expect(readFileSync(join(dir, "Show", "Season 1", "episode (2).mkv"), "utf8")).toBe("incoming");
  });
});

describe("filing into an existing library", () => {
  let dir: string;

  const put = (rel: string, data = rel) => {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), data);
  };
  const read = (rel: string) => readFileSync(join(dir, rel), "utf8");
  const file = async (...rel: string[]) => {
    for (const r of rel) put(r, "incoming");
    return fileTvFolder(dir, planTvFolder(rel)!, rel);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "torlink-tvfile-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("files a folder torrent into the show folder that has a year (the Puffin Rock duplicate)", async () => {
    put("Puffin Rock (2015)/puffin.rock.s01e01.1080p.web.x264-memento.mp4", "e01");
    put("Puffin Rock (2015)/Screens/screen0001.png", "e01");
    const top = "www.SceneTime.com - Puffin.Rock.S01E02.1080p.WEB.x264-MEMENTO";

    const res = await file(
      `${top}/puffin.rock.s01e02.1080p.web.x264-memento.mkv`,
      `${top}/Screens/screen0001.png`,
      `${top}/Torrent Downloaded From www.SceneTime.com.txt`,
    );

    expect(res).toEqual({
      moved: true,
      paths: [
        "Puffin Rock (2015)/Season 1/puffin.rock.s01e02.1080p.web.x264-memento.mkv",
        "Puffin Rock (2015)/Season 1/Screens/screen0001.png",
        "Puffin Rock (2015)/Season 1/Torrent Downloaded From www.SceneTime.com.txt",
      ],
    });
    for (const p of res.paths) expect(read(p)).toBe("incoming");
    expect(readdirSync(dir)).toEqual(["Puffin Rock (2015)"]);
    expect(read("Puffin Rock (2015)/puffin.rock.s01e01.1080p.web.x264-memento.mp4")).toBe("e01");
  });

  it("makes Show/Season N when the show is new", async () => {
    const res = await file("Puffin.Rock.S02E01-MEMENTO/episode.mkv");
    expect(res.paths).toEqual(["Puffin Rock/Season 2/episode.mkv"]);
    expect(readdirSync(dir)).toEqual(["Puffin Rock"]);
  });

  it("reuses a zero-padded season folder, for folder torrents and loose episodes", async () => {
    put("The Bear (2022)/Season 01/e01.mp4");
    const res = await file("The.Bear.S01E02.1080p/The.Bear.S01E02.mkv");
    expect(res.paths).toEqual(["The Bear (2022)/Season 01/The.Bear.S01E02.mkv"]);

    put("The.Bear.S01E03.mkv");
    const loose = await moveLooseEpisode(dir, planLooseEpisodeMove(["The.Bear.S01E03.mkv"])!);
    expect(loose).toBe("The Bear (2022)/Season 01/The.Bear.S01E03.mkv");
  });

  it("sorts a multi-season torrent by each file's own season", async () => {
    const top = "Some Show Season 1";
    const res = await file(
      `${top}/Some.Show.S01E01.mkv`,
      `${top}/Season 2/E01.mkv`,
      `${top}/Some.Show.S02E02.1080p/Some.Show.S02E02.mkv`,
      `${top}/Subs/Some.Show.S02E02.srt`,
    );
    expect(res.paths).toEqual([
      "Some Show/Season 1/Some.Show.S01E01.mkv",
      "Some Show/Season 2/E01.mkv",
      "Some Show/Season 2/Some.Show.S02E02.mkv",
      "Some Show/Season 2/Subs/Some.Show.S02E02.srt",
    ]);
  });

  it("never overwrites a file, and reports the name it used instead", async () => {
    put("Show/Season 1/Show.S01E01.srt", "original");
    const res = await file("Show.S01E01.MESSY/Show.S01E01.srt");
    expect(res.paths).toEqual(["Show/Season 1/Show.S01E01 (2).srt"]);
    expect(read("Show/Season 1/Show.S01E01.srt")).toBe("original");
    expect(read(res.paths[0]!)).toBe("incoming");
  });

  it("renames a video whose conversion would overwrite an existing .mp4", async () => {
    put("Show/Season 1/Show.S01E01.mp4", "original");
    const res = await file("Show.S01E01.MESSY/Show.S01E01.mkv");
    expect(res.paths).toEqual(["Show/Season 1/Show.S01E01 (2).mkv"]);

    put("Show.S01E01.mkv");
    const loose = await moveLooseEpisode(dir, planLooseEpisodeMove(["Show.S01E01.mkv"])!);
    expect(loose).toBe("Show/Season 1/Show.S01E01 (3).mkv");
  });

  it("keeps two shows of the same name but different years apart", async () => {
    put("Twin Peaks (1990)/Season 01/e01.mp4");
    const res = await file("Twin Peaks (2017) S01E01 1080p/e.mkv");
    expect(res.paths).toEqual(["Twin Peaks (2017)/Season 1/e.mkv"]);
  });

  it("does not guess between two existing years", async () => {
    put("Twin Peaks (1990)/Season 01/e01.mp4");
    put("Twin Peaks (2017)/Season 01/e01.mp4");
    const res = await file("Twin.Peaks.S01E02.1080p/e.mkv");
    expect(res.paths).toEqual(["Twin Peaks/Season 1/e.mkv"]);
  });

  it("merges a clean-named folder of coded episodes into the show's existing folder", async () => {
    put("Puffin Rock (2015)/Season 1/e01.mp4");
    const res = await file("Puffin Rock/Puffin.Rock.S01E05.mkv");
    expect(res.paths).toEqual(["Puffin Rock (2015)/Season 1/Puffin.Rock.S01E05.mkv"]);
    expect(existsSync(join(dir, "Puffin Rock"))).toBe(false);
  });

  it("leaves a clean-named folder in place when the show has no other folder", async () => {
    const res = await file("Puffin Rock/Puffin.Rock.S01E05.mkv");
    expect(res).toEqual({ moved: false, paths: ["Puffin Rock/Puffin.Rock.S01E05.mkv"] });
    expect(existsSync(join(dir, "Puffin Rock/Puffin.Rock.S01E05.mkv"))).toBe(true);
  });

  it("leaves files the torrent doesn't own where they are", async () => {
    put("Show.S01E01.MESSY/someone-elses.srt", "other");
    const res = await file("Show.S01E01.MESSY/e.mkv");
    expect(res.paths).toEqual(["Show/Season 1/e.mkv"]);
    expect(read("Show.S01E01.MESSY/someone-elses.srt")).toBe("other");
  });

  it("keeps the old path of a file it could not move", async () => {
    const top = "Show.S01E01.MESSY";
    put(`${top}/e.mkv`);
    const rel = [`${top}/e.mkv`, `${top}/gone.srt`];
    const res = await fileTvFolder(dir, planTvFolder(rel)!, rel);
    expect(res).toEqual({ moved: true, paths: ["Show/Season 1/e.mkv", `${top}/gone.srt`] });
  });
});
