// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../../server/state";
import { TabTitle } from "./TabTitle";
import { StoreContext, type Store } from "../store";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const state: AppState = {
  queue: [
    { id: "active", name: "active", magnet: "magnet:?active", dir: "/tmp", status: "downloading", progress: 1, totalBytes: 1, downloadedBytes: 0, speed: 1, peers: 1, addedAt: 1 },
    { id: "paused", name: "paused", magnet: "magnet:?paused", dir: "/tmp", status: "paused", progress: 1, totalBytes: 1, downloadedBytes: 0, speed: 0, peers: 0, addedAt: 1 },
  ],
  seeds: [], history: [],
  config: { downloadDir: "/tmp", downloadDirs: ["/tmp"], trackers: [], maxDownloadKbps: 0, maxUploadKbps: 0 },
};

const store: Store = {
  config: state.config, state, view: "browser", setView: () => {}, query: "", submitQuery: () => {},
  section: "all", setSection: () => {}, region: "content", setRegion: () => {},
  captureMode: "none", setCaptureMode: () => {}, downloadFocus: null, setDownloadFocus: () => {},
  seedFocus: null, setSeedFocus: () => {}, startDownload: () => {}, cancelDownload: () => {}, toggleDownload: () => {}, setShutdownWhenDone: () => {}, retryFailed: () => {}, removeHistory: () => Promise.resolve({ ok: true }), clearHistory: () => {}, copyMagnet: () => {},
  showError: () => {}, notice: null, setNotice: () => {},
};

describe("TabTitle", () => {
  it("sets the active download title suffix", () => {
    render(<StoreContext.Provider value={store}><TabTitle /></StoreContext.Provider>);
    expect(document.title).toBe("↓1 · torlink");
  });
});
