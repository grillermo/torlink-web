import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkOutput, convertToMp4, ffmpegArgs, findTools, isConvertibleVideo, maxBitrate, mp4PathFor, needsFix, tvReadyVideo, type Probe } from "./convert";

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
      { index: 0, codec_type: "video", codec_name: "h264", pix_fmt: "yuv420p", width: 1920 },
      { index: 1, codec_type: "audio", codec_name: "dts" },
      { index: 2, codec_type: "audio", codec_name: "aac" },
      { index: 3, codec_type: "subtitle", codec_name: "subrip" },
      { index: 4, codec_type: "subtitle", codec_name: "hdmv_pgs_subtitle" },
      { index: 5, codec_type: "attachment", codec_name: "ttf" },
      { index: 6, codec_type: "video", codec_name: "mjpeg", disposition: { attached_pic: 1 } },
    ],
  };

  it("copies what mp4 carries, re-encodes the rest, drops bitmap subs and attachments, keeps cover art", () => {
    const args = ffmpegArgs("in.mkv", "out.mp4", probe, "libx264").join(" ");
    expect(args).toContain("-map 0:0 -map 0:1 -map 0:2 -map 0:3 -map 0:6 ");
    expect(args).not.toContain("0:4");
    expect(args).not.toContain("0:5");
    expect(args).toContain("-c:v:1 copy -disposition:v:1 attached_pic");
    expect(args).toContain("-c:v:0 copy");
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

  it("re-encodes HEVC, 10-bit, 4K and HDR video to 8-bit H.264 at most 1080p", () => {
    const v = (extra: object): Probe => ({ durationSec: 10, streams: [{ index: 0, codec_type: "video", ...extra }] });
    const hevc = ffmpegArgs("in.mp4", "out.mp4", v({ codec_name: "hevc", pix_fmt: "yuv420p10le", width: 1920, height: 1080 }), "h264_videotoolbox").join(" ");
    // No bitrate known: 1080p is assumed to be 8 Mbps, capped at 1.5x that.
    expect(hevc).toContain("-c:v:0 h264_videotoolbox -q:v 75 -maxrate 12000000 -bufsize 24000000 -profile:v high -pix_fmt yuv420p");
    expect(hevc).not.toContain("-vf");
    const tenBit = ffmpegArgs("in.mp4", "out.mp4", v({ codec_name: "h264", pix_fmt: "yuv420p10le", width: 1280 }), "libx264").join(" ");
    expect(tenBit).toContain("-c:v:0 libx264 -preset veryfast -crf 20 -maxrate ");
    const nv = ffmpegArgs("in.mp4", "out.mp4", v({ codec_name: "hevc", pix_fmt: "yuv420p10le", width: 1920, height: 1080, bit_rate: "4000000" }), "h264_nvenc").join(" ");
    expect(nv).toContain("-c:v:0 h264_nvenc -preset p6 -tune hq -rc vbr -cq 27 -b:v 0 -maxrate 6000000 -bufsize 12000000 -profile:v high -pix_fmt yuv420p");
    const uhd = ffmpegArgs("in.mp4", "out.mp4", v({ codec_name: "h264", pix_fmt: "yuv420p", width: 3840, height: 2160 }), "h264_videotoolbox").join(" ");
    expect(uhd).toContain("-vf scale=1920:-2");
    const hdr = ffmpegArgs("in.mp4", "out.mp4", v({ codec_name: "hevc", pix_fmt: "yuv420p10le", width: 3840, height: 1600, color_transfer: "smpte2084" }), "h264_videotoolbox").join(" ");
    expect(hdr).toContain("-hwaccel videotoolbox -hwaccel_output_format videotoolbox_vld -i in.mp4");
    expect(hdr).toContain("-vf scale_vt=w=1920:h=800:color_matrix=bt709:color_primaries=bt709:color_transfer=bt709");
    expect(hdr).not.toContain("-pix_fmt");
    // scale_vt tags its output BT.709 itself; adding -colorspace and friends on top makes
    // VideoToolbox's filter fail with "Function not implemented" (both 4K HDR library files did).
    expect(hdr).not.toContain("-colorspace");
  });

  it("keeps every audio language and the cover art when asked", () => {
    const p: Probe = {
      durationSec: 10,
      streams: [
        { index: 0, codec_type: "video", codec_name: "h264", pix_fmt: "yuv420p", width: 1280 },
        { index: 1, codec_type: "audio", codec_name: "aac", tags: { language: "jpn" } },
        { index: 2, codec_type: "audio", codec_name: "aac", tags: { language: "eng" } },
        { index: 3, codec_type: "video", codec_name: "mjpeg", disposition: { attached_pic: 1 } },
      ],
    };
    const args = ffmpegArgs("in.mp4", "out.mp4", p, "libx264", false, { keepAllAudio: true }).join(" ");
    expect(args).toContain("-map 0:0 -map 0:1 -map 0:2 -map 0:3 ");
    expect(args).toContain("-c:v:1 copy -disposition:v:1 attached_pic");
  });

  it("re-encodes everything and drops subs in fallback mode", () => {
    const args = ffmpegArgs("in.mkv", "out.mp4", probe, "h264_videotoolbox", true).join(" ");
    expect(args).toContain("-c:v:0 h264_videotoolbox");
    expect(args).not.toContain("0:3");
    expect(args).not.toContain("copy");
  });
});

describe("maxBitrate", () => {
  const v = { index: 0, codec_type: "video", codec_name: "hevc", width: 1920, height: 1080 };
  it("is 1.5x the source video, within 1.5-12 Mbps", () => {
    expect(maxBitrate({ ...v, bit_rate: "6000000" }, { streams: [], durationSec: 1 }, 1920)).toBe(9e6);
    expect(maxBitrate({ ...v, bit_rate: "500000" }, { streams: [], durationSec: 1 }, 1920)).toBe(1.5e6);
    expect(maxBitrate({ ...v, bit_rate: "20000000" }, { streams: [], durationSec: 1 }, 1920)).toBe(12e6);
  });
  it("falls back to the file's bitrate, and shrinks with a 4K picture", () => {
    expect(maxBitrate(v, { streams: [], durationSec: 1, bitRate: 4e6 }, 1920)).toBe(5.4e6);
    const uhd = { ...v, width: 3840, height: 2160, bit_rate: "20000000" };
    expect(maxBitrate(uhd, { streams: [], durationSec: 1 }, 1920)).toBe(7.5e6);
  });
});

describe("tvReadyVideo", () => {
  it("accepts only 8-bit SDR H.264 up to 1920 wide", () => {
    expect(tvReadyVideo({ index: 0, codec_name: "h264", pix_fmt: "yuv420p", width: 1920 })).toBe(true);
    expect(tvReadyVideo({ index: 0, codec_name: "hevc", pix_fmt: "yuv420p", width: 1920 })).toBe(false);
    expect(tvReadyVideo({ index: 0, codec_name: "h264", pix_fmt: "yuv420p10le", width: 1920 })).toBe(false);
    expect(tvReadyVideo({ index: 0, codec_name: "h264", pix_fmt: "yuv420p", width: 3840 })).toBe(false);
    expect(tvReadyVideo({ index: 0, codec_name: "h264", pix_fmt: "yuv420p", width: 1920, color_transfer: "smpte2084" })).toBe(false);
  });
});

describe("checkOutput", () => {
  const input: Probe = {
    durationSec: 100,
    chapters: 3,
    streams: [
      { index: 0, codec_type: "video", codec_name: "hevc" },
      { index: 1, codec_type: "audio", codec_name: "aac", tags: { language: "eng" } },
      { index: 2, codec_type: "subtitle", codec_name: "mov_text" },
    ],
  };
  const good: Probe = {
    durationSec: 100.04,
    chapters: 3,
    streams: [
      { index: 0, codec_type: "video", codec_name: "h264", pix_fmt: "yuv420p", width: 1920 },
      { index: 1, codec_type: "audio", codec_name: "aac" },
      { index: 2, codec_type: "subtitle", codec_name: "mov_text" },
    ],
  };
  it("passes a complete output", () => {
    expect(checkOutput(input, good, {}, false)).toBeNull();
  });
  it("catches lost subtitles, chapters, a short file, or video that still isn't TV-ready", () => {
    expect(checkOutput(input, { ...good, streams: good.streams.slice(0, 2) }, {}, false)).toMatch(/subtitle/);
    expect(checkOutput(input, { ...good, chapters: 0 }, {}, false)).toMatch(/chapters/);
    expect(checkOutput(input, { ...good, durationSec: 60 }, {}, false)).toMatch(/duration/);
    const hevc = { ...good, streams: [{ index: 0, codec_type: "video", codec_name: "hevc" }, ...good.streams.slice(1)] };
    expect(checkOutput(input, hevc, {}, false)).toMatch(/video is hevc/);
  });
  it("expects no subtitles in fallback mode", () => {
    expect(checkOutput(input, { ...good, streams: good.streams.slice(0, 2) }, {}, true)).toBeNull();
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
        "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", audio, file,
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

  it.skipIf(!tools)("re-encodes a 10-bit HEVC .mp4 in place, keeping subtitles, chapters, tags and every language", async () => {
    const meta = path.join(dir, "meta.txt");
    writeFileSync(meta, ";FFMETADATA1\ntitle=The Episode\nseason_number=2\nepisode_sort=5\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=Intro\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=Story\n");
    const srt = path.join(dir, "hevc.srt");
    writeFileSync(srt, "1\n00:00:00,000 --> 00:00:01,000\nhola\n");
    const file = path.join(dir, "hevc.mp4");
    execFileSync(tools!.ffmpeg, [
      "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=2",
      "-f", "lavfi", "-i", "sine=duration=2", "-i", srt, "-i", meta,
      "-map", "0", "-map", "1", "-map", "1", "-map", "2", "-map_metadata", "3", "-map_chapters", "3",
      "-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1", "-c:a", "aac", "-c:s", "mov_text",
      "-metadata:s:a:0", "language=jpn", "-metadata:s:a:1", "language=fre", "-metadata:s:s:0", "language=spa", file,
    ], { stdio: "ignore" });
    const opts = { keepAllAudio: true, strict: true };
    expect(await needsFix(tools!, file, opts)).toBe(true);
    await expect(convertToMp4(tools!, file, () => {}, opts)).resolves.toBe(file);
    const info = JSON.parse(execFileSync(tools!.ffprobe, [
      "-v", "error", "-show_streams", "-show_chapters", "-show_format", "-of", "json", file,
    ]).toString());
    // The chapters also travel as a QuickTime chapter track (a data stream), which media-server reads.
    const media = info.streams.filter((s: { codec_type: string }) => s.codec_type !== "data");
    expect(media.map((s: { codec_name: string }) => s.codec_name)).toEqual(["h264", "aac", "aac", "mov_text"]);
    expect(info.streams[0].pix_fmt).toBe("yuv420p");
    expect(media.map((s: { tags?: { language?: string } }) => s.tags?.language).slice(1)).toEqual(["jpn", "fre", "spa"]);
    expect(info.chapters.map((c: { tags: { title: string } }) => c.tags.title)).toEqual(["Intro", "Story"]);
    expect(info.format.tags.title).toBe("The Episode");
    expect(await needsFix(tools!, file, opts)).toBe(false);
  }, 60_000);
});
