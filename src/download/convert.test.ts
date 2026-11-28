import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { convertToMp4, ffmpegArgs, findTools, isConvertibleVideo, mp4PathFor, needsFix, type Probe } from "./convert";

describe("isConvertibleVideo", () => {
  it("picks videos that aren't mp4", () => {
    expect(isConvertibleVideo("Show/S01E01.MKV")).toBe(true);
    expect(isConvertibleVideo("movie.avi")).toBe(true);
    expect(isConvertibleVideo("movie.mp4")).toBe(false);
    expect(isConvertibleVideo("movie.srt")).toBe(false);
    expect(isConvertibleVideo("info.nfo")).toBe(false);
  });
});

describe("mp4PathFor", () => {
  it("swaps the extension", () => {
    expect(mp4PathFor("/d/Show/a.b.mkv")).toBe("/d/Show/a.b.mp4");
  });
});

describe("ffmpegArgs", () => {
  const probe: Probe = {
    durationSec: 10,
    streams: [
      { index: 0, codec_type: "video", codec_name: "hevc" },
      { index: 1, codec_type: "audio", codec_name: "dts" },
      { index: 2, codec_type: "audio", codec_name: "aac" },
      { index: 3, codec_type: "subtitle", codec_name: "subrip" },
      { index: 4, codec_type: "subtitle", codec_name: "hdmv_pgs_subtitle" },
      { index: 5, codec_type: "attachment", codec_name: "ttf" },
      { index: 6, codec_type: "video", codec_name: "mjpeg", disposition: { attached_pic: 1 } },
    ],
  };

  it("copies what mp4 carries, re-encodes the rest, drops bitmap subs and attachments", () => {
    const args = ffmpegArgs("in.mkv", "out.mp4", probe, "libx264").join(" ");
    expect(args).toContain("-map 0:0 -map 0:1 -map 0:2 -map 0:3 ");
    expect(args).not.toContain("0:4");
    expect(args).not.toContain("0:5");
    expect(args).not.toContain("0:6");
    expect(args).toContain("-c:v copy -tag:v hvc1");
    expect(args).toContain("-c:a:0 aac");
    expect(args).toContain("-c:a:1 copy");
    expect(args).toContain("-c:s mov_text");
  });

  it("turns Dolby/DTS audio into AAC sized by channel count, copies AAC", () => {
    const p: Probe = {
      durationSec: 10,
      streams: [
        { index: 0, codec_type: "video", codec_name: "h264" },
        { index: 1, codec_type: "audio", codec_name: "eac3", channels: 6 },
        { index: 2, codec_type: "audio", codec_name: "ac3", channels: 2 },
        { index: 3, codec_type: "audio", codec_name: "aac", channels: 2 },
      ],
    };
    const args = ffmpegArgs("in.mkv", "out.mp4", p, "libx264").join(" ");
    expect(args).toContain("-c:a:0 aac -b:a:0 384k");
    expect(args).toContain("-c:a:1 aac -b:a:1 128k");
    expect(args).toContain("-c:a:2 copy");
  });

  it("keeps only English and Spanish audio, or everything if neither is there", () => {
    const stream = (index: number, language: string) => ({
      index, codec_type: "audio", codec_name: "aac", tags: { language },
    });
    const mixed: Probe = {
      durationSec: 10,
      streams: [{ index: 0, codec_type: "video", codec_name: "h264" }, stream(1, "rus"), stream(2, "eng"), stream(3, "spa"), stream(4, "fre")],
    };
    const kept = ffmpegArgs("in.mkv", "out.mp4", mixed, "libx264").join(" ");
    expect(kept).toContain("-map 0:0 -map 0:2 -map 0:3 ");
    expect(kept).not.toContain("0:1 ");
    expect(kept).not.toContain("0:4");
    const none: Probe = { durationSec: 10, streams: [{ index: 0, codec_type: "video", codec_name: "h264" }, stream(1, "rus"), stream(2, "fre")] };
    expect(ffmpegArgs("in.mkv", "out.mp4", none, "libx264").join(" ")).toContain("-map 0:1 -map 0:2");
  });

  it("re-encodes everything and drops subs in fallback mode", () => {
    const args = ffmpegArgs("in.mkv", "out.mp4", probe, "h264_videotoolbox", true).join(" ");
    expect(args).toContain("-c:v h264_videotoolbox");
    expect(args).not.toContain("0:3");
    expect(args).not.toContain("copy");
  });
});

describe("convertToMp4 (real ffmpeg)", async () => {
  const tools = await findTools();
  const dir = mkdtempSync(path.join(os.tmpdir(), "torlink-convert-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.skipIf(!tools)("converts an mkv with vp9 + opus + srt and deletes it", async () => {
    const srt = path.join(dir, "subs.srt");
    writeFileSync(srt, "1\n00:00:00,000 --> 00:00:01,000\nhello\n");
    const input = path.join(dir, "clip.mkv");
    execFileSync(tools!.ffmpeg, [
      "-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=2",
      "-f", "lavfi", "-i", "sine=duration=2", "-i", srt,
      "-map", "0", "-map", "1", "-map", "2", "-c:v", "libvpx-vp9", "-c:a", "libopus", "-c:s", "srt", input,
    ]);
    const progress: number[] = [];
    const out = await convertToMp4(tools!, input, (f) => progress.push(f));
    expect(out).toBe(path.join(dir, "clip.mp4"));
    expect(existsSync(input)).toBe(false);
    expect(readdirSync(dir).filter((f) => f.includes("torlink-part"))).toEqual([]);
    const codecs = execFileSync(tools!.ffprobe, [
      "-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", out,
    ]).toString().trim().split("\n");
    expect(codecs).toEqual(["h264", "aac", "mov_text"]);
    // Running again after the original is gone finds the finished .mp4.
    await expect(convertToMp4(tools!, input)).resolves.toBe(out);
  }, 60_000);

  it.skipIf(!tools)("rewrites an .mp4 with AC-3 audio in place, and leaves an AAC one alone", async () => {
    const make = (name: string, audio: string) => {
      const file = path.join(dir, name);
      execFileSync(tools!.ffmpeg, [
        "-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=2",
        "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-c:a", audio, file,
      ]);
      return file;
    };
    const dolby = make("dolby.mp4", "ac3");
    const plain = make("plain.mp4", "aac");
    expect(await needsFix(tools!, dolby)).toBe(true);
    expect(await needsFix(tools!, plain)).toBe(false);
    expect(await needsFix(tools!, path.join(dir, "missing.mp4"))).toBe(false);
    await expect(convertToMp4(tools!, dolby)).resolves.toBe(dolby);
    expect(existsSync(dolby)).toBe(true);
    expect(readdirSync(dir).filter((f) => f.includes("torlink-part"))).toEqual([]);
    const codecs = execFileSync(tools!.ffprobe, [
      "-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", dolby,
    ]).toString().trim().split("\n");
    expect(codecs).toEqual(["h264", "aac"]);
    expect(await needsFix(tools!, dolby)).toBe(false);
  }, 60_000);
});
