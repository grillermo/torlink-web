import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// Video files we turn into .mp4 once a download finishes. .mp4 itself is left alone.
const VIDEO_EXTS = new Set([
  ".mkv", ".avi", ".mov", ".m4v", ".wmv", ".flv", ".webm", ".ts", ".m2ts", ".mts",
  ".mpg", ".mpeg", ".vob", ".ogv", ".3gp", ".divx", ".rmvb", ".asf",
]);

export function isConvertibleVideo(file: string): boolean {
  return VIDEO_EXTS.has(path.extname(file).toLowerCase());
}

// An .mp4 download is left as is unless Infuse would reject it: audio it needs Pro for, or
// extra audio languages (see needsFix).
export function isMp4(file: string): boolean {
  return path.extname(file).toLowerCase() === ".mp4";
}

// The .mp4 path a video converts to: same folder and name, .mp4 extension.
export function mp4PathFor(file: string): string {
  return file.slice(0, file.length - path.extname(file).length) + ".mp4";
}

// Codecs an .mp4 holds and players handle as is; anything else is re-encoded.
const COPY_VIDEO = new Set(["h264", "hevc", "mpeg4", "av1"]);
// Infuse's free tier only plays AAC/MP3 audio; Dolby (AC-3, E-AC-3/Atmos) and DTS ask for Pro.
// So only those are copied and everything else becomes AAC (see audioBitrate).
const COPY_AUDIO = new Set(["aac", "mp3"]);
// Audio languages kept (ISO 639-2 and -1). If a file has none of them, all its audio is kept.
const KEEP_LANGS = new Set(["eng", "en", "spa", "es"]);
// Text subtitles become mov_text; bitmap ones (PGS, VobSub) can't go in an .mp4 and are dropped.
const TEXT_SUBS = new Set(["subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text"]);

export interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  channels?: number;
  disposition?: { attached_pic?: number };
  tags?: { language?: string };
}

// AAC bitrate for a re-encoded track: 64k per channel (stereo 128k, 5.1 384k), capped at 512k.
function audioBitrate(channels = 2): string {
  return `${Math.min(512, Math.max(1, channels) * 64)}k`;
}

// English and Spanish audio only; a file with neither keeps every track rather than going silent.
function pickAudio(streams: ProbeStream[]): ProbeStream[] {
  const audio = streams.filter((s) => s.codec_type === "audio");
  const wanted = audio.filter((s) => KEEP_LANGS.has((s.tags?.language ?? "").toLowerCase()));
  return wanted.length > 0 ? wanted : audio;
}

export interface Probe {
  streams: ProbeStream[];
  durationSec: number;
}

// Build the ffmpeg arguments: the first real video stream, every audio stream, the text
// subtitles; copy what an .mp4 can carry, re-encode the rest. `transcodeAll` is the fallback
// when copying fails (a stream ffprobe called fine that the muxer rejects).
export function ffmpegArgs(
  input: string,
  output: string,
  probe: Probe,
  videoEncoder: string,
  transcodeAll = false,
): string[] {
  const video = probe.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = pickAudio(probe.streams);
  const subs = transcodeAll
    ? []
    : probe.streams.filter((s) => s.codec_type === "subtitle" && TEXT_SUBS.has(s.codec_name ?? ""));

  const args = ["-hide_banner", "-nostdin", "-y", "-i", input];
  if (video) args.push("-map", `0:${video.index}`);
  for (const s of audio) args.push("-map", `0:${s.index}`);
  for (const s of subs) args.push("-map", `0:${s.index}`);

  if (video) {
    const codec = video.codec_name ?? "";
    if (!transcodeAll && COPY_VIDEO.has(codec)) {
      args.push("-c:v", "copy");
      // Apple players only open HEVC in an .mp4 tagged hvc1.
      if (codec === "hevc") args.push("-tag:v", "hvc1");
    } else if (videoEncoder === "h264_videotoolbox") {
      args.push("-c:v", "h264_videotoolbox", "-q:v", "65", "-pix_fmt", "yuv420p");
    } else {
      args.push("-c:v", videoEncoder, "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p");
    }
  }
  audio.forEach((s, i) => {
    if (!transcodeAll && COPY_AUDIO.has(s.codec_name ?? "")) args.push(`-c:a:${i}`, "copy");
    else args.push(`-c:a:${i}`, "aac", `-b:a:${i}`, audioBitrate(s.channels));
  });
  if (subs.length > 0) args.push("-c:s", "mov_text");

  args.push("-map_metadata", "0", "-movflags", "+faststart", "-f", "mp4", "-progress", "pipe:1", "-nostats", output);
  return args;
}

export interface Tools {
  ffmpeg: string;
  ffprobe: string;
  videoEncoder: string;
}

// Homebrew's bin isn't on the PATH of a service started outside a login shell.
const SEARCH_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

function locate(name: string): string | null {
  const dirs = [...(process.env.PATH ?? "").split(path.delimiter), ...SEARCH_DIRS];
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, process.platform === "win32" ? `${name}.exe` : name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

let toolsPromise: Promise<Tools | null> | null = null;

// ffmpeg + ffprobe, and the H.264 encoder to use when a stream must be re-encoded (the
// hardware one on a Mac, it is several times faster than libx264). null without ffmpeg.
export function findTools(): Promise<Tools | null> {
  toolsPromise ??= (async () => {
    const ffmpeg = locate("ffmpeg");
    const ffprobe = locate("ffprobe");
    if (!ffmpeg || !ffprobe) return null;
    let encoders = "";
    try {
      encoders = (await run(ffmpeg, ["-hide_banner", "-encoders"], { maxBuffer: 4 << 20 })).stdout;
    } catch {}
    const videoEncoder = /\bh264_videotoolbox\b/.test(encoders)
      ? "h264_videotoolbox"
      : /\blibx264\b/.test(encoders)
        ? "libx264"
        : "mpeg4";
    return { ffmpeg, ffprobe, videoEncoder };
  })();
  return toolsPromise;
}

async function probe(tools: Tools, file: string): Promise<Probe> {
  const { stdout } = await run(
    tools.ffprobe,
    ["-v", "error", "-show_streams", "-show_format", "-of", "json", file],
    { maxBuffer: 16 << 20 },
  );
  const data = JSON.parse(stdout) as { streams?: ProbeStream[]; format?: { duration?: string } };
  return { streams: data.streams ?? [], durationSec: Number(data.format?.duration) || 0 };
}

// Whether a finished download's video needs the conversion pass: any non-.mp4 video, and an
// .mp4 only when its audio isn't AAC/MP3 or it carries languages other than English/Spanish.
export async function needsFix(tools: Tools, file: string): Promise<boolean> {
  if (isConvertibleVideo(file)) return true;
  if (!isMp4(file) || !existsSync(file)) return false;
  try {
    const { streams } = await probe(tools, file);
    const audio = streams.filter((s) => s.codec_type === "audio");
    return audio.some((s) => !COPY_AUDIO.has(s.codec_name ?? "")) || pickAudio(streams).length < audio.length;
  } catch {
    return false;
  }
}

const running = new Set<ChildProcess>();

// Stop every running ffmpeg (on quit). Its download stays "converting" and starts over
// on the next launch.
export function killConversions(): void {
  for (const child of running) child.kill("SIGKILL");
  running.clear();
}

function ffmpeg(tools: Tools, args: string[], durationSec: number, onProgress: (f: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(tools.ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
    running.add(child);
    // Lowest CPU priority (nice 19): a conversion must never slow down the rest of the machine.
    if (child.pid) {
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW);
      } catch {}
    }
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const m = /out_time_us=(\d+)/g;
      let last: RegExpExecArray | null = null;
      for (let hit = m.exec(chunk); hit; hit = m.exec(chunk)) last = hit;
      if (last && durationSec > 0) onProgress(Math.min(1, Number(last[1]) / 1e6 / durationSec));
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      running.delete(child);
      if (code === 0) resolve();
      else reject(new Error(stderr.trim().split("\n").pop() || `ffmpeg exited with ${code}`));
    });
  });
}

// Convert one video to .mp4 next to it and delete the original. Returns the .mp4 path.
// An input that already is the .mp4 is rewritten in place (new audio, same file).
// Resumable: if the original is gone but its .mp4 is there, a previous run finished it.
// On failure the original stays and the partial output is removed.
export async function convertToMp4(
  tools: Tools,
  input: string,
  onProgress: (fraction: number) => void = () => {},
): Promise<string> {
  const output = mp4PathFor(input);
  if (!existsSync(input)) {
    if (existsSync(output)) return output;
    throw new Error(`${path.basename(input)} is missing`);
  }
  const tmp = path.join(path.dirname(output), `.${path.basename(output)}.torlink-part`);
  const inPlace = output === input;
  const info = await probe(tools, input);
  try {
    try {
      await ffmpeg(tools, ffmpegArgs(input, tmp, info, tools.videoEncoder), info.durationSec, onProgress);
    } catch {
      await ffmpeg(tools, ffmpegArgs(input, tmp, info, tools.videoEncoder, true), info.durationSec, onProgress);
    }
    await fs.rename(tmp, output);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
  if (!inPlace) await fs.rm(input, { force: true });
  return output;
}

// Run conversions one at a time across all downloads, so two finishing together don't
// fight over the CPU.
let chain: Promise<unknown> = Promise.resolve();
export function serially<T>(job: () => Promise<T>): Promise<T> {
  const next = chain.then(job, job);
  chain = next.catch(() => {});
  return next;
}
