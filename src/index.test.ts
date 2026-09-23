import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const startup = vi.hoisted(() => {
  const state = { hostAtCliParse: undefined as string | undefined };
  const core = { suspend: vi.fn(), on: vi.fn() };
  const server = {
    once: vi.fn(),
    off: vi.fn(),
    listen: vi.fn((_port: number, _host: string, callback: () => void) => callback()),
    address: vi.fn(() => ({ port: 43210 })),
    close: vi.fn(),
  };
  return {
    state,
    core,
    server,
    loadEnvironment: vi.fn(),
    parseCliArgs: vi.fn(() => {
      state.hostAtCliParse = process.env.HOST;
      return { kind: "run" };
    }),
    boot: vi.fn(async () => core),
    createTorlinkServer: vi.fn(() => server),
  };
});

vi.mock("./cli/args", () => ({ HELP_TEXT: "", parseCliArgs: startup.parseCliArgs }));
vi.mock("./server/core", () => ({ Core: { boot: startup.boot } }));
vi.mock("./server/http", () => ({ createTorlinkServer: startup.createTorlinkServer }));
vi.mock("./server/open", () => ({ openBrowser: vi.fn() }));
vi.mock("./config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./config/env")>();
  startup.loadEnvironment.mockImplementation(actual.loadEnvironment);
  return { ...actual, loadEnvironment: startup.loadEnvironment };
});

const originalCwd = process.cwd();
const originalHost = process.env.HOST;
const originalNoOpen = process.env.TORLINK_NO_OPEN;
let dir = "";
let processOn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  startup.state.hostAtCliParse = undefined;
  dir = mkdtempSync(join(tmpdir(), "torlink-index-"));
  writeFileSync(join(dir, ".env"), "HOST=files.example.test/\n");
  process.chdir(dir);
  delete process.env.HOST;
  process.env.TORLINK_NO_OPEN = "1";
  processOn = vi.spyOn(process, "on").mockImplementation(() => process);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  rmSync(dir, { recursive: true, force: true });
  if (originalHost === undefined) delete process.env.HOST;
  else process.env.HOST = originalHost;
  if (originalNoOpen === undefined) delete process.env.TORLINK_NO_OPEN;
  else process.env.TORLINK_NO_OPEN = originalNoOpen;
});

describe("startup public URL", () => {
  it("loads .env once before parsing CLI and passes its normalized public URL to the server", async () => {
    await import("./index");
    await vi.waitFor(() => expect(startup.createTorlinkServer).toHaveBeenCalledOnce());

    expect(startup.loadEnvironment).toHaveBeenCalledOnce();
    expect(startup.state.hostAtCliParse).toBe("files.example.test/");
    expect(startup.createTorlinkServer).toHaveBeenCalledWith(expect.objectContaining({
      core: startup.core,
      publicBaseUrl: "https://files.example.test",
    }));
    expect(processOn).toHaveBeenCalledTimes(3);
  });

  it("shuts torlink down when the core asks to after a download finishes", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await import("./index");
    await vi.waitFor(() => expect(startup.core.on).toHaveBeenCalledWith("shutdown", expect.any(Function)));

    const onShutdown = startup.core.on.mock.calls.find(([event]) => event === "shutdown")![1] as () => void;
    onShutdown();

    expect(startup.core.suspend).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(0);
  });
});
