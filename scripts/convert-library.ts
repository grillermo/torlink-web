// Convert an existing media library to the format downloads get (see src/download/convert.ts):
// 8-bit H.264 up to 1080p with AAC audio in an .mp4, which Infuse and a budget smart TV's
// browser both play. Unlike downloads it keeps every audio language, never drops subtitles
// (strict), and checks each output against its original before replacing it in place.
//
//   tsx scripts/convert-library.ts [--dry-run] [--min-age-minutes=60] <dir>...
//
// One file at a time at the lowest CPU priority; a failure leaves that original untouched and
// moves on. Files changed in the last hour are skipped, so a download still being written is
// never converted under the torrent client.
//
// Several workers can share a library (another Mac converting copies and moving them back):
// each file is claimed with a ".<name>.converting" file beside it, created exclusively, and
// checked again right before converting, so a file another worker finished or is working on
// is skipped. A claim older than 12 hours is taken to be left over from a crash.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { convertToMp4, findTools, isConvertibleVideo, isMp4, needsFix } from "../src/download/convert";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const minAge = Number(args.find((a) => a.startsWith("--min-age-minutes="))?.split("=")[1] ?? 60);
const roots = args.filter((a) => !a.startsWith("--"));
if (roots.length === 0) {
  console.error("usage: tsx scripts/convert-library.ts [--dry-run] [--min-age-minutes=60] <dir>...");
  process.exit(64);
}

const stamp = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const log = (msg: string) => console.log(`${stamp()} ${msg}`);
const gb = (n: number) => `${(n / 1e9).toFixed(2)} GB`;

async function* walk(dir: string): AsyncGenerator<string> {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue; // ._* AppleDouble files, .torlink-part outputs, system folders
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile() && (isMp4(p) || isConvertibleVideo(p))) yield p;
  }
}

const tools = await findTools();
if (!tools) {
  console.error("ffmpeg/ffprobe not found");
  process.exit(69);
}
const opts = { keepAllAudio: true, strict: true };

const todo: string[] = [];
for (const root of roots) {
  for await (const file of walk(path.resolve(root))) {
    const st = await fs.stat(file);
    if (Date.now() - st.mtimeMs < minAge * 60_000) {
      log(`skip (changed in the last ${minAge} min) ${file}`);
      continue;
    }
    if (await needsFix(tools, file, opts)) todo.push(file);
  }
}
log(`${todo.length} files to convert with ${tools.videoEncoder}`);
if (dryRun) {
  for (const f of todo) console.log(f);
  process.exit(0);
}

const STALE_CLAIM_MS = 12 * 3600_000;
function claimPath(file: string): string {
  return path.join(path.dirname(file), `.${path.basename(file)}.converting`);
}
// Claim a file for this worker; false when another worker has it.
async function claim(file: string): Promise<boolean> {
  const p = claimPath(file);
  try {
    const st = await fs.stat(p);
    if (Date.now() - st.mtimeMs < STALE_CLAIM_MS) return false;
    await fs.rm(p, { force: true });
  } catch {}
  try {
    await fs.writeFile(p, `${os.hostname()} ${process.pid}\n`, { flag: "wx" });
    return true;
  } catch {
    return false;
  }
}

let done = 0, failed = 0, skipped = 0, before = 0, after = 0;
for (const [i, file] of todo.entries()) {
  if (!(await needsFix(tools, file, opts))) {
    skipped++;
    log(`[${i + 1}/${todo.length}] already converted (another worker): ${file}`);
    continue;
  }
  if (!(await claim(file))) {
    skipped++;
    log(`[${i + 1}/${todo.length}] claimed by another worker: ${file}`);
    continue;
  }
  const size = (await fs.stat(file)).size;
  const started = Date.now();
  log(`[${i + 1}/${todo.length}] ${file} (${gb(size)})`);
  try {
    const out = await convertToMp4(tools, file, () => {}, opts);
    const newSize = (await fs.stat(out)).size;
    before += size;
    after += newSize;
    done++;
    log(`  ok in ${Math.round((Date.now() - started) / 1000)}s, ${gb(size)} -> ${gb(newSize)}${out === file ? "" : ` as ${out}`}`);
  } catch (e) {
    failed++;
    log(`  FAILED, original kept: ${e instanceof Error ? e.message : e}`);
  } finally {
    await fs.rm(claimPath(file), { force: true });
  }
}
log(`done: ${done} converted (${gb(before)} -> ${gb(after)}), ${failed} failed, ${skipped} left to other workers`);
process.exit(failed > 0 ? 1 : 0);
