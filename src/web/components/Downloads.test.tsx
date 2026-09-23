// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../../server/state";
import { StoreContext, type Store } from "../store";
import { Downloads } from "./Downloads";

vi.mock("../api", () => ({ uploadTorrent: vi.fn() }));

const state: AppState = {
  config: { downloadDir: "/downloads", downloadDirs: ["/downloads"], trackers: [], maxDownloadKbps: 0, maxUploadKbps: 0 },
  queue: [
    { id: "down", name: "Downloading", magnet: "magnet:?down", dir: "/downloads", status: "downloading", progress: 50, totalBytes: 1_000, downloadedBytes: 500, speed: 100, peers: 2, addedAt: 1 },
    { id: "paused", name: "Paused", magnet: "magnet:?paused", dir: "/downloads", status: "paused", progress: 20, totalBytes: 1_000, downloadedBytes: 200, speed: 0, peers: 0, addedAt: 1 },
    { id: "failed", name: "Failed", magnet: "magnet:?failed", dir: "/downloads", status: "failed", progress: 0, totalBytes: 0, downloadedBytes: 0, speed: 0, peers: 0, error: "disk full", addedAt: 1 },
  ],
  seeds: [],
  history: [{ id: "recent", name: "Recent", magnet: "magnet:?recent", dir: "/downloads", sizeBytes: 2_000, completedAt: Date.now() }],
};

function renderDownloads(overrides: Partial<Store> = {}) {
  const store: Store = {
    config: state.config, state, view: "browser", setView: vi.fn(), query: "", submitQuery: vi.fn(),
    section: "downloads", setSection: vi.fn(), region: "content", setRegion: vi.fn(),
    captureMode: "none", setCaptureMode: vi.fn(), downloadFocus: null, setDownloadFocus: vi.fn(),
    seedFocus: null, setSeedFocus: vi.fn(), startDownload: vi.fn(), cancelDownload: vi.fn(), toggleDownload: vi.fn(), setShutdownWhenDone: vi.fn(), retryFailed: vi.fn(), removeHistory: vi.fn(), clearHistory: vi.fn(), copyMagnet: vi.fn(),
    showError: vi.fn(), notice: null, setNotice: vi.fn(), ...overrides,
  };
  const onOpenHistory = vi.fn();
  const rendered = render(
    <StoreContext.Provider value={store}>
      <Downloads onOpenHistory={onOpenHistory} />
    </StoreContext.Provider>,
  );
  return { ...rendered, store, onOpenHistory };
}

afterEach(cleanup);

describe("Downloads", () => {
  it("offers the upload .torrent button in the panel header", () => {
    const view = renderDownloads();

    expect(view.getByRole("button", { name: /\.torrent/ })).toBeTruthy();
  });

  it("keeps downloading, paused, failed, and recent rows in TUI order", () => {
    const view = renderDownloads();
    const text = view.container.textContent ?? "";

    expect(text).toMatch(/Downloading[\s\S]*Paused[\s\S]*Failed[\s\S]*Recently downloaded[\s\S]*Recent/);
  });

  it("selects rows with click, enters failed details, and dispatches the download actions", () => {
    const view = renderDownloads();
    const pausedRow = view.getByRole("button", { name: /Paused/ });

    fireEvent.click(pausedRow);
    expect(pausedRow.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(window, { key: "p" });
    expect(view.store.toggleDownload).toHaveBeenCalledWith("paused", "resume");
    fireEvent.keyDown(window, { key: "c" });
    expect(view.store.cancelDownload).toHaveBeenCalledWith("paused");

    fireEvent.click(view.getByRole("button", { name: /Failed/ }));
    fireEvent.keyDown(window, { key: "Enter" });
    expect(view.store.showError).toHaveBeenCalledWith(expect.objectContaining({ id: "failed" }));
    fireEvent.keyDown(window, { key: "f" });
    expect(view.store.retryFailed).toHaveBeenCalledOnce();

    fireEvent.click(view.getByRole("button", { name: /Recent/ }));
    fireEvent.keyDown(window, { key: "d" });
    expect(view.store.startDownload).toHaveBeenCalledWith(expect.objectContaining({
      id: "recent",
      dir: "/downloads",
      makeDefault: false,
    }));
    fireEvent.keyDown(window, { key: "c" });
    expect(view.store.removeHistory).toHaveBeenCalledWith("recent");
    fireEvent.keyDown(window, { key: "x" });
    expect(view.store.clearHistory).toHaveBeenCalledOnce();
  });

  it("opens a context menu on an in-progress download to shut the server down when done", () => {
    const view = renderDownloads();

    fireEvent.click(view.getByRole("button", { name: /Downloading/ }));
    const menu = view.getByRole("menu", { name: "Download options" });
    const checkbox = view.getByRole("menuitemcheckbox", { name: "shutdown server when done" }) as HTMLInputElement;
    expect(menu.contains(checkbox)).toBe(true);
    expect(checkbox.checked).toBe(false);

    fireEvent.click(checkbox);
    expect(view.store.setShutdownWhenDone).toHaveBeenCalledWith("down", true);
  });

  it("shows the flag as checked and lets it be cleared", () => {
    const flagged: AppState = { ...state, queue: state.queue.map((item) => item.id === "down" ? { ...item, shutdownWhenDone: true } : item) };
    const view = renderDownloads({ state: flagged });

    fireEvent.contextMenu(view.getByRole("button", { name: /Downloading/ }));
    const checkbox = view.getByRole("menuitemcheckbox", { name: "shutdown server when done" }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);

    fireEvent.click(checkbox);
    expect(view.store.setShutdownWhenDone).toHaveBeenCalledWith("down", false);
  });

  it("closes the context menu by Escape, outside click, or clicking the row again", () => {
    const view = renderDownloads();
    const row = view.getByRole("button", { name: /Downloading/ });

    fireEvent.click(row);
    fireEvent.keyDown(view.getByRole("menu"), { key: "Escape" });
    expect(view.queryByRole("menu")).toBeNull();

    fireEvent.click(row);
    fireEvent.pointerDown(document.body);
    expect(view.queryByRole("menu")).toBeNull();

    fireEvent.click(row);
    fireEvent.click(row);
    expect(view.queryByRole("menu")).toBeNull();
  });

  it("offers no context menu on failed downloads", () => {
    const view = renderDownloads();

    fireEvent.click(view.getByRole("button", { name: /Failed/ }));
    expect(view.queryByRole("menu")).toBeNull();
  });

  it.each([
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
  ])("leaves modified c shortcuts to the browser", (init) => {
    const view = renderDownloads();

    fireEvent.keyDown(window, { key: "c", ...init });
    expect(view.store.cancelDownload).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("button", { name: /Recent/ }));
    fireEvent.keyDown(window, { key: "c", ...init });
    expect(view.store.removeHistory).not.toHaveBeenCalled();
  });

  it("double-clicks a failed row using that row's item", () => {
    const view = renderDownloads();
    fireEvent.click(view.getByRole("button", { name: /Recent/ }));

    fireEvent.doubleClick(view.getByRole("button", { name: /Failed/ }));

    expect(view.store.showError).toHaveBeenCalledWith(expect.objectContaining({ id: "failed" }));
    expect(view.store.startDownload).not.toHaveBeenCalled();
  });

  it("opens a completed torrent by click or Enter", () => {
    const view = renderDownloads();
    fireEvent.click(view.getByRole("button", { name: /Recent/ }));
    expect(view.onOpenHistory).toHaveBeenCalledWith("recent");

    view.onOpenHistory.mockClear();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(view.onOpenHistory).toHaveBeenCalledWith("recent");
  });

  it("opens a focused completed row exactly once for plain Enter", () => {
    const view = renderDownloads();
    const recentRow = view.getByRole("button", { name: /Recent/ });
    fireEvent.click(recentRow);
    view.onOpenHistory.mockClear();
    recentRow.focus();

    const defaultAllowed = fireEvent.keyDown(recentRow, { key: "Enter" });
    if (defaultAllowed) fireEvent.click(recentRow);

    expect(view.onOpenHistory).toHaveBeenCalledOnce();
    expect(view.onOpenHistory).toHaveBeenCalledWith("recent");
  });

  it("does not open a focused completed row for Shift+Enter", () => {
    const view = renderDownloads();
    const recentRow = view.getByRole("button", { name: /Recent/ });
    fireEvent.click(recentRow);
    view.onOpenHistory.mockClear();
    recentRow.focus();

    const defaultAllowed = fireEvent.keyDown(recentRow, { key: "Enter", shiftKey: true });
    if (defaultAllowed) fireEvent.click(recentRow);

    expect(view.onOpenHistory).not.toHaveBeenCalled();
  });

  it("does not open a completed torrent when Enter targets a focused row action", () => {
    const view = renderDownloads();
    fireEvent.keyDown(window, { key: "ArrowUp" });

    const downloadAgain = view.getByRole("button", { name: "download again" });
    downloadAgain.focus();
    fireEvent.keyDown(downloadAgain, { key: "Enter" });
    expect(view.onOpenHistory).not.toHaveBeenCalled();

    fireEvent.click(downloadAgain);
    expect(view.store.startDownload).toHaveBeenCalledWith(expect.objectContaining({
      id: "recent",
      dir: "/downloads",
      makeDefault: false,
    }));
    expect(view.onOpenHistory).not.toHaveBeenCalled();

    const remove = view.getByRole("button", { name: "remove" });
    remove.focus();
    fireEvent.keyDown(remove, { key: "Enter" });
    expect(view.onOpenHistory).not.toHaveBeenCalled();

    fireEvent.click(remove);
    expect(view.store.removeHistory).toHaveBeenCalledWith("recent");
    expect(view.onOpenHistory).not.toHaveBeenCalled();
  });

  it("gates keyboard handling outside content and clears download focus on unmount", () => {
    const view = renderDownloads({ region: "sidebar" });
    fireEvent.keyDown(window, { key: "p" });
    expect(view.store.toggleDownload).not.toHaveBeenCalled();
    view.unmount();
    expect(view.store.setDownloadFocus).toHaveBeenLastCalledWith(null);
  });
});
