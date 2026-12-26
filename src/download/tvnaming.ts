import { existsSync, promises as fs } from "node:fs";
import path from "node:path";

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
const seasonSuffixRe = /[\s._-]+(?:season|temporada|series)[\s._-]*\d{1,2}$/i;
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
// tags, everything from an episode code or scene-release junk token onward, and a
// trailing season suffix. Dots become spaces only when nothing else already did (keeps
// "Mr. Robot" if it ever reaches that far).
export function cleanShowName(raw: string): string {
  let s = raw.replace(sitePrefixRe, "").replace(bracketRe, " ");
  const code = seasonEpisodeRe.exec(s) ?? crossEpisodeRe.exec(s);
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

export interface TvRenamePlan {
  topName: string;
  cleanName: string;
}

// Whether a finished download's folder needs straightening, and what to rename it to.
// Null means leave it alone: no common folder, it doesn't look like a TV release, or
// cleaning it wouldn't actually change anything.
export function planTvRename(relativeFilePaths: readonly string[]): TvRenamePlan | null {
  const topName = commonTopFolder(relativeFilePaths);
  if (!topName || !looksLikeTvDownload(topName)) return null;
  const cleanName = cleanShowName(topName);
  if (!cleanName || cleanName === topName) return null;
  return { topName, cleanName };
}

// Rewrites every path's leading folder from topName to cleanName (plain string surgery:
// topName is exactly each path's own first "/"-separated segment, see commonTopFolder).
export function renamedFilePaths(
  relativeFilePaths: readonly string[],
  topName: string,
  cleanName: string,
): string[] {
  return relativeFilePaths.map((f) => cleanName + f.slice(topName.length));
}

// A loose download's season, read off the same embedded episode code looksLikeTvDownload and
// cleanShowName use. Null when there is no code to read one from (a season-suffix-only match,
// never seen on a single episode file, has no episode number to anchor a season either).
function extractSeason(name: string): number | null {
  const m = seasonEpisodeSeasonCaptureRe.exec(name) ?? crossEpisodeSeasonCaptureRe.exec(name);
  return m ? Number(m[1]) : null;
}

export interface LooseEpisodeMovePlan {
  fileName: string;
  showName: string;
  season: number;
}

// Whether a finished download that is a single file with no wrapping folder is a TV episode
// that needs moving into its show's "Show/Season N" folder (see moveLooseEpisode), and where.
// Null leaves it alone: more than one loose file, a path that still has a folder of its own
// (handled by planTvRename instead), no TV signal, or no episode code to read a season from.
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

function uniquePath(p: string): string {
  const ext = path.extname(p);
  const base = p.slice(0, p.length - ext.length);
  let n = 2;
  let candidate = `${base} (${n})${ext}`;
  while (existsSync(candidate)) {
    n++;
    candidate = `${base} (${n})${ext}`;
  }
  return candidate;
}

// Moves every entry of src into dest, recursing into subfolders (a show's "Season N"
// folders), then removes the now-empty src. Used instead of a plain rename when dest
// already exists — a later season of a show already renamed once lands in a fresh,
// differently-junked folder and must merge into the existing one rather than fail.
async function moveMerge(src: string, dest: string): Promise<void> {
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    let to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await fs.mkdir(to, { recursive: true });
      await moveMerge(from, to);
    } else {
      if (existsSync(to)) to = uniquePath(to);
      await fs.rename(from, to);
    }
  }
  await fs.rm(src, { recursive: true, force: true });
}

// Renames a finished download's top-level folder in place. Merges into an existing
// folder of the same clean name instead of overwriting it.
export async function renameTvFolder(baseDir: string, topName: string, cleanName: string): Promise<void> {
  const from = path.join(baseDir, topName);
  const to = path.join(baseDir, cleanName);
  if (existsSync(to)) await moveMerge(from, to);
  else await fs.rename(from, to);
}

// A show folder's own name for comparison, ignoring a trailing "(Year)" media-server (or an
// earlier straightening of a different season) may have added, and case.
function normalizeShowFolderName(name: string): string {
  return name.replace(/\s*\(\d{4}\)\s*$/, "").trim().toLowerCase();
}

// Moves a finished download's loose episode file (no wrapping folder of its own) into its
// show's "Show/Season N" folder, the layout media-server's library expects — merging into an
// existing show folder (matched by name, ignoring a year suffix) instead of making a second,
// differently-named one, and never clobbering a same-named file already there. Returns the
// file's new path, relative to baseDir.
export async function moveLooseEpisode(baseDir: string, plan: LooseEpisodeMovePlan): Promise<string> {
  const entries = await fs.readdir(baseDir, { withFileTypes: true });
  const target = normalizeShowFolderName(plan.showName);
  const existing = entries.find((e) => e.isDirectory() && normalizeShowFolderName(e.name) === target);
  const showDirName = existing ? existing.name : plan.showName;
  const seasonDirName = `Season ${plan.season}`;
  const destDir = path.join(baseDir, showDirName, seasonDirName);
  await fs.mkdir(destDir, { recursive: true });
  let destPath = path.join(destDir, plan.fileName);
  if (existsSync(destPath)) destPath = uniquePath(destPath);
  await fs.rename(path.join(baseDir, plan.fileName), destPath);
  return [showDirName, seasonDirName, path.basename(destPath)].join("/");
}
