// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HistoryItem } from "../../download/history";
import type { SeedItem } from "../../download/types";
import { DownloadedTorrentDetail } from "./DownloadedTorrentDetail";

const item: HistoryItem = {
  id: "abc",
  name: "Movie",
  source: "yts",
  description: "A full source description.",
  seeders: 12,
  sizeBytes: 1024,
  magnet: "magnet:?xt=urn:btih:abc",
  dir: "/downloads",
  rootPath: "/downloads/Movie",
  filePaths: ["/downloads/Movie/Movie.mkv", "/downloads/Movie/Subtitles/en.srt"],
  completedAt: 1_700_000_000_000,
};

const seed: SeedItem = {
  id: "abc",
  name: "Movie",
  source: "yts",
  magnet: "magnet:?xt=urn:btih:abc",
  dir: "/downloads",
  sizeBytes: 1024,
  status: "seeding",
  uploadSpeed: 512,
  uploaded: 2048,
  peers: 3,
};

function renderDetail(overrides: {
  item?: HistoryItem;
  seed?: SeedItem;
  onBack?: () => void;
  onDownloadAgain?: (value: HistoryItem) => void;
  onRemove?: (value: HistoryItem) => Promise<boolean>;
} = {}) {
  const onBack = overrides.onBack ?? vi.fn();
  const onDownloadAgain = overrides.onDownloadAgain ?? vi.fn();
  const onRemove = overrides.onRemove ?? vi.fn().mockResolvedValue(true);
  const view = render(
    <DownloadedTorrentDetail
      item={Object.prototype.hasOwnProperty.call(overrides, "item") ? overrides.item : item}
      seed={overrides.seed}
      onBack={onBack}
      onDownloadAgain={onDownloadAgain}
      onRemove={onRemove}
    />,
  );
  return { ...view, onBack, onDownloadAgain, onRemove };
}

afterEach(cleanup);

describe("DownloadedTorrentDetail", () => {
  it("renders complete metadata, description, and every exact path", () => {
    const view = renderDetail();

    expect(view.getByText("Movie")).toBeTruthy();
    expect(view.getByText("completed")).toBeTruthy();
    expect(view.getByText("A full source description.")).toBeTruthy();
    expect(view.getByText("/downloads")).toBeTruthy();
    expect(view.getByText("/downloads/Movie")).toBeTruthy();
    expect(view.getByText("/downloads/Movie/Movie.mkv")).toBeTruthy();
    expect(view.getByText("/downloads/Movie/Subtitles/en.srt")).toBeTruthy();
    expect(view.getByText("magnet:?xt=urn:btih:abc")).toBeTruthy();
    expect(view.getByText("2")).toBeTruthy();
  });

  it("renders matching live seeding statistics", () => {
    const view = renderDetail({ seed });

    expect(view.getByText("seeding")).toBeTruthy();
    expect(view.getByText("512 B/s")).toBeTruthy();
    expect(view.getByText("2.00 KB")).toBeTruthy();
    expect(view.getByText("3")).toBeTruthy();
  });

  it("renders a not-found state with a Back action", () => {
    const view = renderDetail({ item: undefined });

    expect(view.getByText("Download not found")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "back" }));
    expect(view.onBack).toHaveBeenCalledOnce();
  });

  it("uses approved unavailable copy for legacy records", () => {
    const legacy = { ...item, description: undefined, rootPath: undefined, filePaths: undefined };
    const view = renderDetail({ item: legacy });

    expect(view.getByText("No description available.")).toBeTruthy();
    expect(view.getAllByText("Unavailable for downloads completed before path tracking")).toHaveLength(2);
    expect(view.getByText("/downloads")).toBeTruthy();
  });

  it("passes the exact history item to Download again", () => {
    const view = renderDetail();

    fireEvent.click(view.getByRole("button", { name: "download again" }));
    expect(view.onDownloadAgain).toHaveBeenCalledWith(item);
  });

  it("does not navigate after successful Remove because App owns navigation", async () => {
    const view = renderDetail({ onRemove: vi.fn().mockResolvedValue(true) });

    fireEvent.click(view.getByRole("button", { name: "remove" }));
    await Promise.resolve();
    expect(view.onRemove).toHaveBeenCalledWith(item);
    expect(view.onBack).not.toHaveBeenCalled();
  });

  it("keeps content mounted after failed Remove", async () => {
    const view = renderDetail({ onRemove: vi.fn().mockResolvedValue(false) });

    fireEvent.click(view.getByRole("button", { name: "remove" }));
    await Promise.resolve();
    expect(view.onRemove).toHaveBeenCalledWith(item);
    expect(view.getByText("A full source description.")).toBeTruthy();
    expect(view.onBack).not.toHaveBeenCalled();
  });

  it("goes Back by action and plain Escape only", () => {
    const view = renderDetail();

    fireEvent.click(view.getByRole("button", { name: "back" }));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Escape", altKey: true });
    fireEvent.keyDown(window, { key: "Escape", metaKey: true });

    expect(view.onBack).toHaveBeenCalledTimes(2);
  });
});
