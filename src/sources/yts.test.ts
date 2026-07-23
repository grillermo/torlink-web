import { describe, expect, it } from "vitest";
import { mapYtsResponse } from "./yts";

describe("mapYtsResponse", () => {
  it("copies a movie description onto each torrent variant", () => {
    const results = mapYtsResponse({ data: { movies: [{
      title_long: "Example (2026)",
      description_full: "A complete source description.",
      torrents: [{ hash: "A".repeat(40), quality: "1080p", size_bytes: 10 }],
    }] } });
    expect(results[0]).toMatchObject({
      description: "A complete source description.",
      infoHash: "a".repeat(40),
    });
  });

  it("omits blank descriptions", () => {
    const results = mapYtsResponse({ data: { movies: [{
      title: "Example",
      description_full: "   ",
      torrents: [{ hash: "B".repeat(40) }],
    }] } });
    expect(results[0]).not.toHaveProperty("description");
  });
});
