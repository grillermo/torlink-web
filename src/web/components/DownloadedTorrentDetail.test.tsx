// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HistoryItem } from "../../download/history";
import type { SeedItem } from "../../download/types";
import { DownloadedTorrentDetail } from "./DownloadedTorrentDetail";

const themeCss = readFileSync("src/web/theme.css", "utf8");

function ruleBody(selector: string): string {
  const start = themeCss.indexOf(`.${selector}`);
  expect(start, `expected .${selector} CSS rule`).toBeGreaterThanOrEqual(0);
  const open = themeCss.indexOf("{", start);
  return themeCss.slice(open + 1, themeCss.indexOf("}", open));
}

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
  publicBaseUrl?: string;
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
      publicBaseUrl={overrides.publicBaseUrl}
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
    expect(view.getAllByRole("link", { name: "download to this device" })[0]!.getAttribute("href"))
      .toBe("https://localhost/download/abc/0");
  });

  it("renders matching live seeding statistics", () => {
    const view = renderDetail({ seed });

    expect(view.getAllByText("seeding")).toHaveLength(2);
    expect(view.getByText("512 B/s")).toBeTruthy();
    expect(view.getByText("2.00 KB")).toBeTruthy();
    expect(view.getByText("3")).toBeTruthy();
  });

  it("renders the seed status exactly in the detail header", () => {
    const view = renderDetail({ seed });

    expect(view.container.querySelector(".download-detail-header")?.textContent).toBe("Movieseeding");
  });

  it("keeps a long unbroken header name wrappable inside the Panel", () => {
    renderDetail({ item: { ...item, name: "a".repeat(400) } });

    expect(ruleBody("download-detail-header")).toContain("min-width: 0;");
    expect(ruleBody("download-detail-header strong")).toContain("overflow-wrap: anywhere;");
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

  it("renders one public link for a single-file torrent", () => {
    const single = { ...item, filePaths: ["/downloads/Movie.mkv"] };
    const view = renderDetail({
      item: single,
      publicBaseUrl: "https://torlink.chiq.me",
    });

    const links = view.getAllByRole("link", { name: "download to this device" });
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute("href"))
      .toBe("https://torlink.chiq.me/download/abc/0");
  });

  it("renders one public link beside every multi-file path", () => {
    const view = renderDetail({ publicBaseUrl: "https://torlink.chiq.me" });

    const links = view.getAllByRole("link", { name: "download to this device" });
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://torlink.chiq.me/download/abc/0",
      "https://torlink.chiq.me/download/abc/1",
    ]);
  });

  it.each([
    ["legacy", { ...item, filePaths: undefined }],
    ["empty", { ...item, filePaths: [] }],
  ])("renders no public link for %s paths", (_label, unavailable) => {
    const view = renderDetail({
      item: unavailable,
      publicBaseUrl: "https://torlink.chiq.me",
    });

    expect(view.queryByRole("link", { name: "download to this device" })).toBeNull();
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

  it("goes Back by action and unmodified Escape only", () => {
    const view = renderDetail();

    fireEvent.click(view.getByRole("button", { name: "back" }));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Escape", altKey: true });
    fireEvent.keyDown(window, { key: "Escape", metaKey: true });
    fireEvent.keyDown(window, { key: "Escape", shiftKey: true });

    expect(view.onBack).toHaveBeenCalledTimes(2);
  });
});
