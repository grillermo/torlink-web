import { describe, expect, it, afterAll, afterEach, beforeEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Core as CoreInstance } from "./core";

const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-core-"));
process.env.TORLINK_STATE_DIR = stateDir;
const { defaultConfig, saveConfig } = await import("../config/config");
const { Core } = await import("./core");

const cores: CoreInstance[] = [];
beforeEach(async () => {
  await saveConfig({ ...defaultConfig });
});

afterEach(() => {
  for (const c of cores.splice(0)) c.suspend();
});

afterAll(async () => {
  await saveConfig({ ...defaultConfig });
  await fs.rm(stateDir, { recursive: true, force: true });
});

async function boot(): Promise<CoreInstance> {
  const c = await Core.boot();
  cores.push(c);
  return c;
}

describe("Core actions", () => {
  it("boots with a config and empty queue", async () => {
    const core = await boot();
    expect(core.config.downloadDir).toBeTruthy();
    expect(core.queue.getItems()).toEqual([]);
  });

  it("setThrottle parses raw input and reports the TUI notice", async () => {
    const core = await boot();
    const r = core.setThrottle("download", "500");
    expect(r.ok).toBe(true);
    expect(r.notice).toBe("Throttle: ↓ 500 KB/s");
    expect(core.config.maxDownloadKbps).toBe(500);
    // unchanged value -> unchanged notice
    expect(core.setThrottle("download", "500").notice).toBe("↓ throttle unchanged.");
    // blank means no cap
    expect(core.setThrottle("download", "").notice).toBe("Throttle: ↓ unlimited");
    expect(core.config.maxDownloadKbps).toBe(0);
  });

  it("setTrackers detects no-op and reports counts", async () => {
    const core = await boot();
    expect(core.setTrackers([]).notice).toBe("Trackers unchanged.");
    expect(core.setTrackers(["udp://a:1"]).notice).toBe("Saved 1 tracker.");
    expect(core.setTrackers([]).notice).toBe("Cleared extra trackers.");
  });

  it("useFolder normalizes, creates and activates; removeFolder refuses the active dir", async () => {
    const core = await boot();
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = path.join(os.tmpdir(), "torlink-test-state", "dl-a");
    const r = await core.useFolder(dir);
    expect(r.ok).toBe(true);
    expect(core.config.downloadDir).toBe(dir);
    expect(core.config.downloadDirs).toContain(dir);
    expect(core.removeFolder(dir).notice).toBe("Can't remove the active folder.");
  });

  it("starts downloads in the current default folder when no target is supplied", async () => {
    const core = await boot();
    const add = vi.spyOn(core.queue, "add").mockImplementation(() => {});
    const input = { id: "default", name: "default.iso", magnet: "magnet:?xt=urn:btih:default" };

    const result = await core.startDownload(input);

    expect(result.ok).toBe(true);
    expect(add).toHaveBeenCalledWith(input, core.config.downloadDir);
  });

  it("starts downloads in an explicit target and saves it as the new default", async () => {
    const core = await boot();
    const add = vi.spyOn(core.queue, "add").mockImplementation(() => {});
    const input = { id: "target", name: "target.iso", magnet: "magnet:?xt=urn:btih:target" };
    const dir = path.join(stateDir, "confirmed-target");

    const result = await core.startDownload(input, { dir, makeDefault: true });

    expect(result.ok).toBe(true);
    expect(core.config.downloadDir).toBe(dir);
    expect(core.config.downloadDirs[0]).toBe(dir);
    expect(add).toHaveBeenCalledWith(input, dir);
  });

  it("starts downloads in a one-shot target without changing the default folder", async () => {
    const core = await boot();
    const add = vi.spyOn(core.queue, "add").mockImplementation(() => {});
    const input = { id: "again", name: "again.iso", magnet: "magnet:?xt=urn:btih:again" };
    const original = core.config.downloadDir;
    const dir = path.join(stateDir, "one-shot-target");

    const result = await core.startDownload(input, { dir, makeDefault: false });

    expect(result.ok).toBe(true);
    expect(core.config.downloadDir).toBe(original);
    expect(core.config.downloadDirs).not.toContain(dir);
    expect(add).toHaveBeenCalledWith(input, dir);
  });

  it("does not queue an explicit target download when the folder cannot be created", async () => {
    const core = await boot();
    const add = vi.spyOn(core.queue, "add").mockImplementation(() => {});
    const input = { id: "blocked", name: "blocked.iso", magnet: "magnet:?xt=urn:btih:blocked" };
    const file = path.join(stateDir, "not-a-dir");
    await fs.writeFile(file, "x");

    const result = await core.startDownload(input, { dir: path.join(file, "child"), makeDefault: true });

    expect(result.ok).toBe(false);
    expect(add).not.toHaveBeenCalled();
  });

  it("emits update when config changes", async () => {
    const core = await boot();
    let hits = 0;
    core.on("update", () => hits++);
    core.setThrottle("upload", "100");
    expect(hits).toBe(1);
  });
});
