import { describe, it, expect } from "vitest";
import { parseMagnet, normalizeInfoHash, buildMagnet, mergeMagnetTrackers } from "./magnet";

describe("parseMagnet", () => {
  it("keeps a full 40-char hex info hash", () => {
    const hash = "abcdef0123456789abcdef0123456789abcdef01";
    const m = parseMagnet(`magnet:?xt=urn:btih:${hash}&dn=Cool+Movie`);
    expect(m?.infoHash).toBe(hash);
    expect(m?.infoHash.length).toBe(40);
    expect(m?.name).toBe("Cool Movie");
  });

  it("decodes a 32-char base32 hash to 40-char hex", () => {
    const m = parseMagnet("magnet:?xt=urn:btih:MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U&dn=X");
    expect(m?.infoHash.length).toBe(40);
    expect(m?.infoHash).toMatch(/^[a-f0-9]{40}$/);
  });

  it("falls back to the hash as the name when dn is absent", () => {
    const hash = "abcdef0123456789abcdef0123456789abcdef01";
    const m = parseMagnet(`magnet:?xt=urn:btih:${hash}`);
    expect(m?.name).toBe(hash);
  });

  it("returns null for non-magnets and malformed hashes", () => {
    expect(parseMagnet("not a magnet")).toBeNull();
    expect(parseMagnet("magnet:?xt=urn:btih:tooshort")).toBeNull();
    expect(parseMagnet("prefix magnet:?xt=urn:btih:" + "a".repeat(40))).toBeNull();
  });
});

describe("normalizeInfoHash", () => {
  it("lowercases 40-char hex", () => {
    expect(normalizeInfoHash("ABCDEF0123456789ABCDEF0123456789ABCDEF01")).toBe(
      "abcdef0123456789abcdef0123456789abcdef01",
    );
  });
  it("decodes 32-char base32 to 40-char hex", () => {
    expect(normalizeInfoHash("MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U")).toMatch(/^[a-f0-9]{40}$/);
  });
});

describe("buildMagnet", () => {
  it("builds a magnet with encoded name and trackers", () => {
    const out = buildMagnet("abc123", "My Movie 2024");
    expect(out).toContain("xt=urn:btih:abc123");
    expect(out).toContain("dn=My%20Movie%202024");
    expect(out).toContain("&tr=");
    // At least one non-UDP tracker, so UDP-blocked networks can still announce.
    expect(out).toContain(encodeURIComponent("http://tracker.opentrackr.org:1337/announce"));
  });
  it("puts extra trackers ahead of the public defaults", () => {
    const own = "http://private.example.org/announce?pk=xyz";
    const out = buildMagnet("abc123", "Thing", [own]);
    const mine = out.indexOf(`&tr=${encodeURIComponent(own)}`);
    expect(mine).toBeGreaterThan(-1);
    expect(mine).toBeLessThan(
      out.indexOf(encodeURIComponent("udp://tracker.opentrackr.org:1337/announce")),
    );
  });
  it("keeps one copy of a tracker that is also a default, and drops blanks", () => {
    const dupe = "udp://tracker.opentrackr.org:1337/announce";
    const out = buildMagnet("abc123", "Thing", [dupe, "  ", dupe]);
    expect(out.split(`&tr=${encodeURIComponent(dupe)}`).length - 1).toBe(1);
  });
});

describe("mergeMagnetTrackers", () => {
  const hash = "abcdef0123456789abcdef0123456789abcdef01";
  const own = "udp://private.example:6969/announce/passkey";

  it("appends only the trackers the primary is missing", () => {
    const primary = buildMagnet(hash, "X");
    const merged = mergeMagnetTrackers(primary, [buildMagnet(hash, "X", [own])]);
    const tr = new URL(merged).searchParams.getAll("tr");
    expect(tr).toContain(own);
    expect(new Set(tr).size).toBe(tr.length);
    expect(merged.startsWith(primary)).toBe(true);
  });

  it("returns the primary untouched when the others add nothing", () => {
    const primary = buildMagnet(hash, "X");
    expect(mergeMagnetTrackers(primary, [buildMagnet(hash, "X")])).toBe(primary);
    expect(mergeMagnetTrackers(primary, [])).toBe(primary);
  });

  it("keeps parameters buildMagnet does not write", () => {
    const primary = `magnet:?xt=urn:btih:${hash}&dn=X&xl=1234`;
    const merged = mergeMagnetTrackers(primary, [buildMagnet(hash, "X", [own])]);
    expect(new URL(merged).searchParams.get("xl")).toBe("1234");
    expect(new URL(merged).searchParams.getAll("tr")).toContain(own);
  });

  it("leaves anything that is not a magnet exactly as it came", () => {
    expect(mergeMagnetTrackers("not a magnet", [buildMagnet(hash, "X", [own])])).toBe(
      "not a magnet",
    );
    expect(mergeMagnetTrackers("", [])).toBe("");
  });

  it("ignores others that are not magnets", () => {
    const primary = buildMagnet(hash, "X");
    expect(mergeMagnetTrackers(primary, ["nonsense", ""])).toBe(primary);
  });
});
