import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadEnvironment, publicBaseUrl } from "./env";

const dirs: string[] = [];
const originalHost = process.env.HOST;

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (originalHost === undefined) delete process.env.HOST;
  else process.env.HOST = originalHost;
});

describe("public host", () => {
  it("normalizes a hostname to HTTPS", () => {
    expect(publicBaseUrl("torlink.chiq.me")).toBe("https://torlink.chiq.me");
  });

  it("preserves an explicit scheme and removes trailing slashes", () => {
    expect(publicBaseUrl("http://localhost:5173/")).toBe("http://localhost:5173");
  });

  it.each(["", "   "])("falls back to localhost for blank host %j", (host) => {
    expect(publicBaseUrl(host)).toBe("https://localhost");
  });

  it("falls back to localhost when HOST is missing", () => {
    delete process.env.HOST;
    expect(publicBaseUrl()).toBe("https://localhost");
  });

  it("loads HOST and uses it when no argument is supplied", () => {
    const dir = mkdtempSync(join(tmpdir(), "torlink-env-"));
    dirs.push(dir);
    const file = join(dir, ".env");
    writeFileSync(file, "HOST=files.example.test\n");
    delete process.env.HOST;

    loadEnvironment(file);

    expect(process.env.HOST).toBe("files.example.test");
    expect(publicBaseUrl()).toBe("https://files.example.test");
  });
});
