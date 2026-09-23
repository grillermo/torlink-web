// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../../server/state";
import { StoreContext, type Store } from "../store";
import { UploadTorrentButton } from "./UploadTorrentButton";

const uploadTorrent = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ uploadTorrent }));

const state: AppState = {
  config: { downloadDir: "/downloads", downloadDirs: ["/downloads"], trackers: [], maxDownloadKbps: 0, maxUploadKbps: 0 },
  queue: [], seeds: [], history: [],
};

function renderButton() {
  const store = {
    config: state.config, state, view: "browser", setView: vi.fn(), query: "", submitQuery: vi.fn(),
    section: "downloads", setSection: vi.fn(), region: "content", setRegion: vi.fn(),
    captureMode: "none", setCaptureMode: vi.fn(), downloadFocus: null, setDownloadFocus: vi.fn(),
    seedFocus: null, setSeedFocus: vi.fn(), startDownload: vi.fn(), cancelDownload: vi.fn(),
    toggleDownload: vi.fn(), setShutdownWhenDone: vi.fn(), retryFailed: vi.fn(), removeHistory: vi.fn(), clearHistory: vi.fn(),
    copyMagnet: vi.fn(), showError: vi.fn(), notice: null, setNotice: vi.fn(),
  } as unknown as Store;
  const rendered = render(
    <StoreContext.Provider value={store}>
      <UploadTorrentButton />
    </StoreContext.Provider>,
  );
  return { ...rendered, store };
}

function pick(container: HTMLElement): void {
  const input = container.querySelector("input[type=file]") as HTMLInputElement;
  const file = new File([new Uint8Array([1, 2, 3])], "example.torrent");
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
}

afterEach(() => {
  cleanup();
  uploadTorrent.mockReset();
});

describe("UploadTorrentButton", () => {
  it("starts the folder-confirmation flow for a parsed torrent", async () => {
    uploadTorrent.mockResolvedValue({
      ok: true, kind: "parsed", id: "abc", name: "Example",
      magnet: "magnet:?xt=urn:btih:abc", sizeBytes: 16,
    });
    const view = renderButton();

    pick(view.container);

    await waitFor(() => expect(view.store.startDownload).toHaveBeenCalledWith({
      id: "abc", name: "Example", magnet: "magnet:?xt=urn:btih:abc", sizeBytes: 16, confirmTarget: true,
    }));
    expect(view.store.setNotice).not.toHaveBeenCalled();
  });

  it("notices a duplicate and starts nothing", async () => {
    uploadTorrent.mockResolvedValue({ ok: true, kind: "duplicate", where: "seeding", name: "Example" });
    const view = renderButton();

    pick(view.container);

    await waitFor(() => expect(view.store.setNotice).toHaveBeenCalledWith("Already seeding: Example"));
    expect(view.store.startDownload).not.toHaveBeenCalled();
  });

  it("notices an invalid file and starts nothing", async () => {
    uploadTorrent.mockResolvedValue({ ok: false, error: "Not a valid .torrent file" });
    const view = renderButton();

    pick(view.container);

    await waitFor(() => expect(view.store.setNotice).toHaveBeenCalledWith("Not a valid .torrent file"));
    expect(view.store.startDownload).not.toHaveBeenCalled();
  });

  it("opens the file picker when the button is clicked", () => {
    const view = renderButton();
    const input = view.container.querySelector("input[type=file]") as HTMLInputElement;
    const click = vi.spyOn(input, "click");

    expect(input.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(view.getByRole("button", { name: /\.torrent/ }));

    expect(click).toHaveBeenCalledOnce();
  });

  it("does not filter files in the native picker", () => {
    const view = renderButton();
    const input = view.container.querySelector("input[type=file]") as HTMLInputElement;

    expect(input.getAttribute("accept")).toBeNull();
  });
});
