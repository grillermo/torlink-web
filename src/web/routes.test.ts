import { describe, expect, it } from "vitest";
import { downloadDetailPath, downloadFilePath, downloadFileUrl, overlayPath, overlayToPrompt, parseRoute, promptToOverlay, sectionPath } from "./routes";

describe("parseRoute", () => {
  it("maps / to the splash", () => {
    expect(parseRoute("/", "")).toEqual({
      view: "splash", section: "all", overlay: null, downloadId: null, query: "", redirect: false,
    });
  });

  it("maps a section path with a query", () => {
    expect(parseRoute("/movies", "?q=dune")).toEqual({
      view: "browser", section: "movies", overlay: null, downloadId: null, query: "dune", redirect: false,
    });
  });

  it("maps a section path with an overlay", () => {
    expect(parseRoute("/downloads/settings", "")).toEqual({
      view: "browser", section: "downloads", overlay: "settings", downloadId: null, query: "", redirect: false,
    });
  });

  it("maps an encoded completed-download ID", () => {
    expect(parseRoute("/downloads/hash%20value", "")).toEqual({
      view: "browser", section: "downloads", overlay: null, downloadId: "hash value", query: "", redirect: false,
    });
  });

  it("keeps reserved download overlays out of detail IDs", () => {
    expect(parseRoute("/downloads/settings", "").overlay).toBe("settings");
    expect(parseRoute("/downloads/help", "").overlay).toBe("help");
  });

  it("rejects detail shapes outside downloads and malformed IDs", () => {
    expect(parseRoute("/movies/hash", "").redirect).toBe(true);
    expect(parseRoute("/downloads/%", "").redirect).toBe(true);
    expect(parseRoute("/downloads/hash/extra", "").redirect).toBe(true);
  });

  it("flags unknown sections for redirect", () => {
    expect(parseRoute("/nope", "").redirect).toBe(true);
  });

  it("flags unknown overlays and extra segments for redirect", () => {
    expect(parseRoute("/all/nope", "").redirect).toBe(true);
    expect(parseRoute("/all/settings/extra", "").redirect).toBe(true);
  });
});

describe("path builders", () => {
  it("builds section and overlay paths, encoding the query", () => {
    expect(sectionPath("all", "")).toBe("/all");
    expect(sectionPath("movies", "dune 2")).toBe("/movies?q=dune%202");
    expect(overlayPath("downloads", "settings", "")).toBe("/downloads/settings");
    expect(overlayPath("all", "throttle-download", "x")).toBe("/all/throttle-download?q=x");
    expect(downloadDetailPath("hash value")).toBe("/downloads/hash%20value");
  });
});

it("builds encoded public file URLs", () => {
  expect(downloadFilePath("a/b", 2)).toBe("/download/a%2Fb/2");
  expect(downloadFileUrl("https://torlink.chiq.me/", "a/b", 2))
    .toBe("https://torlink.chiq.me/download/a%2Fb/2");
});

describe("prompt mapping", () => {
  it("round-trips prompts through overlay slugs", () => {
    expect(promptToOverlay("download")).toBe("throttle-download");
    expect(promptToOverlay("upload")).toBe("throttle-upload");
    expect(promptToOverlay("folder")).toBe("folder");
    expect(promptToOverlay("trackers")).toBe("trackers");
    expect(overlayToPrompt("throttle-download")).toBe("download");
    expect(overlayToPrompt("throttle-upload")).toBe("upload");
    expect(overlayToPrompt("folder")).toBe("folder");
    expect(overlayToPrompt("settings")).toBeNull();
    expect(overlayToPrompt("help")).toBeNull();
    expect(overlayToPrompt(null)).toBeNull();
  });
});
