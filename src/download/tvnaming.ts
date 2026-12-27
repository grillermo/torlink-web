import { existsSync, promises as fs, readdirSync, renameSync } from "node:fs";
import path from "node:path";
import { isConvertibleVideo, isMp4 } from "./convert";

// A torrent's own name often carries a scene release's junk straight into the folder
// media-server will treat as the show itself: a site prefix ("www.SceneTime.com - "),
// resolution/codec tags, or a literal episode code, or ends in a "Season N" suffix that
// belongs on a subfolder, not the show's own name. media-server's TMDB search only strips
// a trailing "(Year)" (see its showQuery/cleanTitle in naming.go), so any of this left in
// a folder name sends that search nowhere and the show never gets a poster, backdrop or
// episode art — exactly what happened to Daniel Tiger's Neighborhood ("...Season 1") and
// Puffin Rock ("www.SceneTime.com - Puffin.Rock.S01E01.1080p.WEB.x264-MEMENTO") before
// someone noticed and renamed them by hand. This straightens a finished download's folder
// the same way, before it ever reaches the library.
const seasonEpisodeRe = /\bs\d{1,2}[ ._-]?e\d{1,3}\b/i;
const crossEpisodeRe = /\b\d{1,2}x\d{2,3}\b/i;
const seasonEpisodeSeasonCaptureRe = /\bs(\d{1,2})[ ._-]?e\d{1,3}\b/i;
const crossEpisodeSeasonCaptureRe = /\b(\d{1,2})x\d{2,3}\b/i;
// A season pack's tag ("Puffin.Rock.S01.1080p").
const seasonPackRe = /(?<=[\s._-])s(\d{2})(?=[\s._-]|$)/i;
const seasonDirRe = /^(?:season|temporada|series|s)[\s._-]*(\d{1,2})$/i;
const seasonSuffixRe = /[\s._-]+(?:season|temporada|series)[\s._-]*(\d{1,2})$/i;
const junkRe = /\b(480p|576p|720p|1080p|2160p|4k|uhd|x264|x265|h\.?264|h\.?265|hevc|web-?dl|web-?rip|bluray|blu-ray|brrip|bdrip|hdtv|dvdrip|hdrip|aac|ac3|dts|10bit|proper|repack|remux|amzn|dsnp|atvp|hmax|hdr10|hdr|dv)\b/i;
const bracketRe = /\[[^\]]*\]/g;
const sitePrefixRe = /^www\.[\w.-]+\.\w{2,}\s*-\s*/i;

// Whether a torrent's top-level folder name looks like a TV release rather than an
// already-clean show name: an embedded episode code, or a trailing season suffix. Movies
// and games almost never match either, so this alone is enough to gate the cleanup to TV
// downloads without needing to know the download's category.
export function looksLikeTvDownload(topName: string): boolean {
  return seasonEpisodeRe.test(topName) || crossEpisodeRe.test(topName) || seasonSuffixRe.test(topName);
}

// Strips a torrent folder name down to the show title alone: a site prefix, bracketed
// tags, everything from an episode code, season tag or scene-release junk token onward, and a
// trailing season suffix. Dots become spaces only when nothing else already did (keeps
// "Mr. Robot" if it ever reaches that far).
export function cleanShowName(raw: string): string {
  let s = raw.replace(sitePrefixRe, "").replace(bracketRe, " ");
  const code = seasonEpisodeRe.exec(s) ?? crossEpisodeRe.exec(s) ?? seasonPackRe.exec(s);
  if (code) {
    s = s.slice(0, code.index);
  } else {
    const junk = junkRe.exec(s);
    if (junk) s = s.slice(0, junk.index);
  }
  s = s.replace(seasonSuffixRe, "").replace(/_/g, " ");
  if (!s.includes(" ")) s = s.replace(/\./g, " ");
  s = s.split(/\s+/).filter(Boolean).join(" ");
  return s.replace(/^[\s\-.([]+|[\s\-.([]+$/g, "");
}

// The folder every one of a torrent's files share, or null when there is none (a loose
// single file with no wrapping folder — out of scope here, there is nothing to rename).
export function commonTopFolder(relativeFilePaths: readonly string[]): string | null {
  if (relativeFilePaths.length === 0) return null;
  const parts = relativeFilePaths.map((f) => f.split("/"));
  if (!parts.every((p) => p.length > 1)) return null;
  const top = parts[0]![0]!;
  return parts.every((p) => p[0] === top) ? top : null;
}

export interface TvFolderPlan {
  topName: string;
  showName: string;
  // The folder's own name is no TV release's, only its files' are: it may already be a good
  // show folder, so touch it only to merge it into another folder of the same show.
  mergeOnly: boolean;
}

// Whether a finished download's folder is a TV release to file into its show's folder (see
// fileTvFolder). Null means leave it alone: no common folder, or no sign of TV.
export function planTvFolder(relativeFilePaths: readonly string[]): TvFolderPlan | null {
  const topName = commonTopFolder(relativeFilePaths);
  if (!topName) return null;
  const mergeOnly = !looksLikeTvDownload(topName);
  if (mergeOnly && !relativeFilePaths.some((f) => extractSeason(path.posix.basename(f)) !== null)) return null;
  const showName = cleanShowName(topName);
  if (!showName || (!mergeOnly && showName === topName)) return null;
  return { topName, showName, mergeOnly };
}

// A loose download's season, read off the same embedded episode code looksLikeTvDownload and
// cleanShowName use. Null when there is no code to read one from (a season-suffix-only match,
// never seen on a single episode file, has no episode number to anchor a season either).
function extractSeason(name: string): number | null {
  const m = seasonEpisodeSeasonCaptureRe.exec(name) ?? crossEpisodeSeasonCaptureRe.exec(name);
  return m ? Number(m[1]) : null;
}

// The season a folder's name stands for: "Season 2", or a release's own name.
function folderSeason(name: string): number | null {
  const m = seasonDirRe.exec(name) ?? seasonSuffixRe.exec(name) ?? seasonPackRe.exec(name);
  return extractSeason(name) ?? (m ? Number(m[1]) : null);
}

export interface LooseEpisodeMovePlan {
  fileName: string;
  showName: string;
  season: number;
}

// Whether a finished download that is a single file with no wrapping folder is a TV episode
// that needs moving into its show's "Show/Season N" folder (see moveLooseEpisode), and where.
// Null leaves it alone: more than one loose file, a path that still has a folder of its own
// (handled by planTvFolder instead), no TV signal, or no episode code to read a season from.
export function planLooseEpisodeMove(relativeFilePaths: readonly string[]): LooseEpisodeMovePlan | null {
  if (relativeFilePaths.length !== 1) return null;
  const fileName = relativeFilePaths[0]!;
  if (fileName.includes("/")) return null;
  const base = fileName.slice(0, fileName.length - path.extname(fileName).length);
  if (!looksLikeTvDownload(base)) return null;
  const season = extractSeason(base);
  if (season === null) return null;
  const showName = cleanShowName(base);
  if (!showName) return null;
  return { fileName, showName, season };
}

// Whether a file can't be put at p without losing another one, now or later: a video also
// clashes with a same-named video of another extension, since converting either to .mp4 would
// overwrite the other.
function isTaken(p: string): boolean {
  if (existsSync(p)) return true;
  const isVideo = (f: string) => isConvertibleVideo(f) || isMp4(f);
  if (!isVideo(p)) return false;
  const stem = path.parse(p).name.toLowerCase();
  return readdirSync(path.dirname(p)).some((f) => isVideo(f) && path.parse(f).name.toLowerCase() === stem);
}

function freePath(p: string): string {
  const ext = path.extname(p);
  const base = p.slice(0, p.length - ext.length);
  let candidate = p;
  for (let n = 2; isTaken(candidate); n++) candidate = `${base} (${n})${ext}`;
  return candidate;
}

// Moves a file into destDir, under a numbered name when its own is taken, and returns the name
// used. The check and the rename are one synchronous step, so two downloads finishing together
// can't both pick the same free name.
async function moveInto(from: string, destDir: string): Promise<string> {
  await fs.mkdir(destDir, { recursive: true });
  const to = freePath(path.join(destDir, path.basename(from)));
  renameSync(from, to);
  return path.basename(to);
}

// A show name's readings as title + year, for comparing. "(2015)" is always a year; a bare
// trailing one may be ("Puffin Rock 2015") or may belong to the title ("Space 1999").
function readings(name: string): { title: string; year: string | null }[] {
  const flat = (s: string) =>
    s
      .normalize("NFKD")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[\p{M}'’`]/gu, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const paren = /^(.*)\((\d{4})\)\s*$/.exec(name);
  if (paren) return [{ title: flat(paren[1]!), year: paren[2]! }];
  const title = flat(name);
  const bare = /^(.+) ((?:19|20)\d{2})$/.exec(title);
  return [{ title, year: null }, ...(bare ? [{ title: bare[1]!, year: bare[2]! }] : [])];
}

// Whether two folder names mean the same show: case, punctuation and a year only one of them
// has don't matter, two different years do (Twin Peaks 1990 and 2017).
export function sameShow(a: string, b: string): boolean {
  return readings(a).some((x) =>
    readings(b).some(
      (y) => x.title !== "" && x.title === y.title && (x.year === y.year || x.year === null || y.year === null),
    ),
  );
}

async function subfolders(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

// The folder in baseDir that already holds this show, or null. An exact name wins; a name that
// fits several shows told apart only by their years is nobody's.
async function findShowFolder(baseDir: string, showName: string, except?: string): Promise<string | null> {
  const names = (await subfolders(baseDir)).filter((n) => n.toLowerCase() !== except?.toLowerCase());
  if (names.includes(showName)) return showName;
  const matches = names.filter((n) => sameShow(n, showName));
  return matches.every((n) => sameShow(n, matches[0]!)) ? (matches[0] ?? null) : null;
}

// The show's existing folder for a season however it is written ("Season 01"), else "Season N".
async function seasonFolder(showDir: string, season: number): Promise<string> {
  const existing = (await subfolders(showDir)).find((n) => Number(seasonDirRe.exec(n)?.[1] ?? NaN) === season);
  return existing ?? `Season ${season}`;
}

// Removes the folders the moved files left empty, from each one up to its top folder.
async function removeEmptied(baseDir: string, movedFrom: readonly string[]): Promise<void> {
  const dirs = new Set<string>();
  for (const file of movedFrom) {
    for (let d = path.posix.dirname(file); d !== "."; d = path.posix.dirname(d)) dirs.add(d);
  }
  const deepestFirst = [...dirs].sort((a, b) => b.split("/").length - a.split("/").length);
  for (const d of deepestFirst) {
    const full = path.join(baseDir, d);
    const left = await fs.readdir(full).catch(() => []);
    if (left.length === 1 && left[0] === ".DS_Store") await fs.rm(path.join(full, ".DS_Store"), { force: true });
    await fs.rmdir(full).catch(() => {}); // refuses a folder that still holds something
  }
}

export interface FiledFolder {
  moved: boolean;
  // Where each file is now, in the order given.
  paths: string[];
}

// Moves a finished download's files out of its own top folder into the show's folder: the one
// the library already has for that show, else a new one. Each file goes under the season its
// name or folder says (else the torrent's), keeping subfolders like "Subs". Only the
// torrent's own files move, none overwrites another, and one that fails to move keeps its path.
export async function fileTvFolder(
  baseDir: string,
  plan: TvFolderPlan,
  relativeFilePaths: readonly string[],
): Promise<FiledFolder> {
  const existing = await findShowFolder(baseDir, plan.showName, plan.topName);
  if (!existing && plan.mergeOnly) return { moved: false, paths: [...relativeFilePaths] };
  const showDir = existing ?? plan.showName;

  const files = relativeFilePaths.map((f) => {
    const dirs = f.split("/").slice(1);
    const name = dirs.pop()!;
    const season = [extractSeason(name), ...dirs.map(folderSeason).reverse()].find((s) => s !== null) ?? null;
    // "Season 2" and per-episode release folders are replaced by the show's own season folder.
    while (dirs.length > 0 && folderSeason(dirs[0]!) !== null) dirs.shift();
    return { from: f, dirs, season };
  });
  const seasons = new Set(files.flatMap((f) => (f.season === null ? [] : [f.season])));
  const torrentSeason = folderSeason(plan.topName) ?? (seasons.size === 1 ? [...seasons][0]! : null);

  const paths: string[] = [];
  const movedFrom: string[] = [];
  for (const f of files) {
    const season = f.season ?? torrentSeason;
    try {
      const seasonDir = season === null ? [] : [await seasonFolder(path.join(baseDir, showDir), season)];
      const dest = [showDir, ...seasonDir, ...f.dirs];
      const name = await moveInto(path.join(baseDir, f.from), path.join(baseDir, ...dest));
      paths.push([...dest, name].join("/"));
      movedFrom.push(f.from);
    } catch (e) {
      console.error(`torlink: moving ${f.from} into ${showDir} failed: ${e instanceof Error ? e.message : e}`);
      paths.push(f.from);
    }
  }
  await removeEmptied(baseDir, movedFrom);
  return { moved: movedFrom.length > 0, paths };
}

// Moves a finished download's loose episode file (no wrapping folder of its own) into its
// show's "Show/Season N" folder, the same way. Returns the file's new path, relative to baseDir.
export async function moveLooseEpisode(baseDir: string, plan: LooseEpisodeMovePlan): Promise<string> {
  const showDir = (await findShowFolder(baseDir, plan.showName)) ?? plan.showName;
  const seasonDir = await seasonFolder(path.join(baseDir, showDir), plan.season);
  const name = await moveInto(path.join(baseDir, plan.fileName), path.join(baseDir, showDir, seasonDir));
  return [showDir, seasonDir, name].join("/");
}
