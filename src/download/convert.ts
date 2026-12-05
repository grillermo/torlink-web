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

// An .mp4 download is left as is unless a TV browser or Infuse would reject it (see needsFix).
export function isMp4(file: string): boolean {
  return path.extname(file).toLowerCase() === ".mp4";
}

// The .mp4 path a video converts to: same folder and name, .mp4 extension.
export function mp4PathFor(file: string): string {
  return file.slice(0, file.length - path.extname(file).length) + ".mp4";
}

// The target is a file that plays everywhere it's watched: Infuse, and the browser of a budget
// smart TV through media-server. Those browsers reliably decode only 8-bit H.264 up to 1080p, so
// that's the one video format copied as is; HEVC, AV1, 10-bit and 4K are re-encoded.
const COPY_PIX_FMTS = new Set(["yuv420p", "yuvj420p"]);
const MAX_WIDTH = 1920;
// HDR transfer functions, tone-mapped to SDR BT.709 when re-encoding (TVs' browsers show PQ as
// a dark, washed-out picture).
const HDR_TRANSFERS = new Set(["smpte2084", "arib-std-b67"]);
// Infuse's free tier only plays AAC/MP3 audio; Dolby (AC-3, E-AC-3/Atmos) and DTS ask for Pro,
// and TV browsers rarely decode them either. So only those are copied and everything else
// becomes AAC (see audioBitrate).
const COPY_AUDIO = new Set(["aac", "mp3"]);
// Audio languages kept (ISO 639-2 and -1). If a file has none of them, all its audio is kept.
const KEEP_LANGS = new Set(["eng", "en", "spa", "es"]);
// Text subtitles become mov_text; bitmap ones (PGS, VobSub) can't go in an .mp4 and are dropped.
const TEXT_SUBS = new Set(["subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text"]);
// Cover art an .mp4 can carry as is.
const COVER_CODECS = new Set(["mjpeg", "png"]);

export interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  channels?: number;
  pix_fmt?: string;
  width?: number;
  height?: number;
  color_transfer?: string;
  bit_rate?: string;
  disposition?: { attached_pic?: number };
  tags?: { language?: string };
}

export interface ConvertOptions {
  // Keep every audio language instead of English/Spanish only (the library pass, which must
  // not lose anything a file already has).
  keepAllAudio?: boolean;
  // Never fall back to re-encoding everything and dropping subtitles: fail and keep the
  // original instead.
  strict?: boolean;
}

// AAC bitrate for a re-encoded track: 64k per channel (stereo 128k, 5.1 384k), capped at 512k.
function audioBitrate(channels = 2): string {
  return `${Math.min(512, Math.max(1, channels) * 64)}k`;
}

// English and Spanish audio only; a file with neither keeps every track rather than going silent.
function pickAudio(streams: ProbeStream[], opts: ConvertOptions = {}): ProbeStream[] {
  const audio = streams.filter((s) => s.codec_type === "audio");
  if (opts.keepAllAudio) return audio;
  const wanted = audio.filter((s) => KEEP_LANGS.has((s.tags?.language ?? "").toLowerCase()));
  return wanted.length > 0 ? wanted : audio;
}

function mainVideo(streams: ProbeStream[]): ProbeStream | undefined {
  return streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
}

// Whether a video stream plays as is in a TV browser: 8-bit 4:2:0 H.264, at most 1080p wide.
export function tvReadyVideo(s: ProbeStream): boolean {
  return (
    s.codec_name === "h264" &&
    COPY_PIX_FMTS.has(s.pix_fmt ?? "yuv420p") &&
    (s.width ?? 0) <= MAX_WIDTH &&
    !HDR_TRANSFERS.has(s.color_transfer ?? "")
  );
}

export interface Probe {
  streams: ProbeStream[];
  durationSec: number;
  chapters?: number;
  bitRate?: number; // the whole file's, bits per second
}

// The ceiling for a re-encode, in bits per second: 1.5x the source video's bitrate (H.264 needs
// more than HEVC for the same picture), scaled down with the picture when shrinking 4K, kept
// within 1.5-12 Mbps. VideoToolbox's quality mode alone spends several times the source's bits
// on film grain (Akira: 28 Mbps from a 6 Mbps source) for no measurable gain; capped it lands
// near the source's size at the same SSIM.
export function maxBitrate(video: ProbeStream, probe: Probe, outWidth: number): number {
  let src = Number(video.bit_rate) || 0;
  if (!src && probe.bitRate) src = probe.bitRate * 0.9; // the file's, minus a guess at audio
  const width = video.width || outWidth || MAX_WIDTH;
  if (!src) src = 8e6 * (width * (video.height || (width * 9) / 16)) / (1920 * 1080);
  const scale = outWidth && width > outWidth ? (outWidth / width) ** 2 : 1;
  return Math.round(Math.min(12e6, Math.max(1.5e6, src * 1.5 * scale)));
}

// What a conversion keeps: the main video, the chosen audio, text subtitles and cover art
// (the last two not in fallback mode).
export function plan(probe: Probe, opts: ConvertOptions = {}, transcodeAll = false) {
  const video = mainVideo(probe.streams);
  const audio = pickAudio(probe.streams, opts);
  const subs = transcodeAll
    ? []
    : probe.streams.filter((s) => s.codec_type === "subtitle" && TEXT_SUBS.has(s.codec_name ?? ""));
  const cover = transcodeAll
    ? undefined
    : probe.streams.find((s) => s.disposition?.attached_pic && COVER_CODECS.has(s.codec_name ?? ""));
  return { video, audio, subs, cover };
}

// Build the ffmpeg arguments: the first real video stream, the chosen audio, the text
// subtitles and cover art; copy what plays everywhere, re-encode the rest. `transcodeAll` is
// the fallback when copying fails (a stream ffprobe called fine that the muxer rejects).
export function ffmpegArgs(
  input: string,
  output: string,
  probe: Probe,
  videoEncoder: string,
  transcodeAll = false,
  opts: ConvertOptions = {},
): string[] {
  const { video, audio, subs, cover } = plan(probe, opts, transcodeAll);
  const copyVideo = !!video && !transcodeAll && tvReadyVideo(video);
  const vt = videoEncoder === "h264_videotoolbox";
  const hdr = !!video && HDR_TRANSFERS.has(video.color_transfer ?? "");
  const wide = !!video && (video.width ?? 0) > MAX_WIDTH;
  // Width and height after shrinking anything wider than 1080p (height kept even).
  const height = wide && video?.height ? Math.round((video.height * MAX_WIDTH) / video.width! / 2) * 2 : 0;
  // HDR is tone-mapped by VideoToolbox's scaler, which needs the frames decoded on the GPU.
  const hwTonemap = !copyVideo && hdr && vt;

  const args = ["-hide_banner", "-nostdin", "-y"];
  if (hwTonemap) args.push("-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld");
  args.push("-i", input);
  if (video) args.push("-map", `0:${video.index}`);
  for (const s of audio) args.push("-map", `0:${s.index}`);
  for (const s of subs) args.push("-map", `0:${s.index}`);
  if (cover) args.push("-map", `0:${cover.index}`);

  if (video) {
    if (copyVideo) {
      args.push("-c:v:0", "copy");
    } else {
      if (hwTonemap) {
        const size = wide ? `w=${MAX_WIDTH}:h=${height}:` : "";
        args.push("-vf", `scale_vt=${size}color_matrix=bt709:color_primaries=bt709:color_transfer=bt709`);
      } else if (wide) {
        args.push("-vf", `scale=${MAX_WIDTH}:-2`);
      }
      const cap = video ? maxBitrate(video, probe, wide ? MAX_WIDTH : video.width ?? 0) : 0;
      if (vt) {
        // q 75: about 70% of an HEVC source's bitrate at SSIM 0.986; higher doubles the size
        // for no visible gain, lower softens the picture.
        args.push("-c:v:0", "h264_videotoolbox", "-q:v", "75", "-maxrate", String(cap), "-bufsize", String(cap * 2), "-profile:v", "high");
        if (!hwTonemap) args.push("-pix_fmt", "yuv420p");
      } else if (videoEncoder === "h264_nvenc") {
        // NVIDIA: CQ 27 matched the M2's SSIM (0.985) at the smallest size of any encoder tried,
        // 12x real time on an RTX 4070.
        args.push("-c:v:0", "h264_nvenc", "-preset", "p6", "-tune", "hq", "-rc", "vbr", "-cq", "27", "-b:v", "0", "-maxrate", String(cap), "-bufsize", String(cap * 2), "-profile:v", "high", "-pix_fmt", "yuv420p");
      } else {
        // On a CPU (an Intel Mac, Linux) x264 veryfast CRF 20 matches the M2's SSIM at a third
        // of the size its VideoToolbox makes at a set bitrate; same ceiling as above.
        args.push("-c:v:0", videoEncoder, "-preset", "veryfast", "-crf", "20", "-maxrate", String(cap), "-bufsize", String(cap * 2), "-pix_fmt", "yuv420p");
      }
    }
  }
  audio.forEach((s, i) => {
    if (!transcodeAll && COPY_AUDIO.has(s.codec_name ?? "")) args.push(`-c:a:${i}`, "copy");
    else args.push(`-c:a:${i}`, "aac", `-b:a:${i}`, audioBitrate(s.channels));
  });
  if (subs.length > 0) args.push("-c:s", "mov_text");
  if (cover) args.push("-c:v:1", "copy", "-disposition:v:1", "attached_pic");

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
    ["-v", "error", "-show_streams", "-show_format", "-show_chapters", "-of", "json", file],
    { maxBuffer: 16 << 20 },
  );
  const data = JSON.parse(stdout) as {
    streams?: ProbeStream[];
    format?: { duration?: string; bit_rate?: string };
    chapters?: unknown[];
  };
  return {
    streams: data.streams ?? [],
    durationSec: Number(data.format?.duration) || 0,
    chapters: data.chapters?.length ?? 0,
    bitRate: Number(data.format?.bit_rate) || 0,
  };
}

// Compare a finished conversion with what it was meant to hold, so an output that lost a
// subtitle track, the chapters or the end of the video never replaces its original.
export function checkOutput(input: Probe, output: Probe, opts: ConvertOptions, transcodeAll: boolean): string | null {
  const want = plan(input, opts, transcodeAll);
  const count = (type: string) =>
    output.streams.filter((s) => s.codec_type === type && !s.disposition?.attached_pic).length;
  const slack = Math.max(2, input.durationSec * 0.01);
  if (input.durationSec > 0 && Math.abs(output.durationSec - input.durationSec) > slack)
    return `duration ${output.durationSec.toFixed(1)}s, expected ${input.durationSec.toFixed(1)}s`;
  if (want.video && count("video") !== 1) return `${count("video")} video streams, expected 1`;
  const video = mainVideo(output.streams);
  if (video && !tvReadyVideo(video)) return `video is ${video.codec_name} ${video.pix_fmt} ${video.width}px`;
  if (count("audio") !== want.audio.length) return `${count("audio")} audio streams, expected ${want.audio.length}`;
  if (count("subtitle") !== want.subs.length) return `${count("subtitle")} subtitle streams, expected ${want.subs.length}`;
  if ((output.chapters ?? 0) !== (input.chapters ?? 0)) return `${output.chapters} chapters, expected ${input.chapters}`;
  return null;
}

// Whether a video needs the conversion pass: any non-.mp4 video, and an .mp4 only when its
// video isn't TV-ready H.264, its audio isn't AAC/MP3, or (downloads only) it carries
// languages other than English/Spanish.
export async function needsFix(tools: Tools, file: string, opts: ConvertOptions = {}): Promise<boolean> {
  if (isConvertibleVideo(file)) return true;
  if (!isMp4(file) || !existsSync(file)) return false;
  try {
    const { streams } = await probe(tools, file);
    const audio = streams.filter((s) => s.codec_type === "audio");
    const video = mainVideo(streams);
    return (
      (!!video && !tvReadyVideo(video)) ||
      audio.some((s) => !COPY_AUDIO.has(s.codec_name ?? "")) ||
      pickAudio(streams, opts).length < audio.length
    );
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
  opts: ConvertOptions = {},
): Promise<string> {
  const output = mp4PathFor(input);
  if (!existsSync(input)) {
    if (existsSync(output)) return output;
    throw new Error(`${path.basename(input)} is missing`);
  }
  const tmp = path.join(path.dirname(output), `.${path.basename(output)}.torlink-part`);
  const inPlace = output === input;
  const info = await probe(tools, input);
  const attempt = async (transcodeAll: boolean) => {
    await ffmpeg(tools, ffmpegArgs(input, tmp, info, tools.videoEncoder, transcodeAll, opts), info.durationSec, onProgress);
    const problem = checkOutput(info, await probe(tools, tmp), opts, transcodeAll);
    if (problem) throw new Error(`converted ${path.basename(input)} is incomplete: ${problem}`);
  };
  try {
    try {
      await attempt(false);
    } catch (e) {
      if (opts.strict) throw e;
      await attempt(true);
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
