import { EventEmitter } from "node:events";
import { TorrentEngine, message, type AddHandlers } from "./engine";
import {
  saveQueue,
  saveQueueSync,
  saveSeeds,
  saveSeedsSync,
  saveTorrentMeta,
  torrentMetaPath,
  torrentMetaExists,
  deleteTorrentMeta,
  type SeedRecord,
} from "./persist";
import { saveHistory, saveHistorySync, type HistoryItem } from "./history";
import { resolveDownloadPaths } from "./paths";
import { convertToMp4, findTools, isConvertibleVideo, isMp4, killConversions, mp4PathFor, needsFix, serially } from "./convert";
import { moveLooseEpisode, planLooseEpisodeMove, planTvRename, renamedFilePaths, renameTvFolder } from "./tvnaming";
import path from "node:path";
import { disarmBootMarker } from "./bootguard";
import { trackersOf } from "../sources/magnet";
import type { QueueItem, SeedItem } from "./types";
import type { SourceId } from "../sources/types";

/**
 * A real seed never pulls data off the network: verifying on-disk files reads
 * the disk (network speed stays 0), only fetching *missing* data raises it. So
 * sustained network download on a "seed" means its files are gone or partial.
 * Size-agnostic (a 50 GB verify never trips it) and cross-platform (webtorrent
 * owns the real on-disk paths, so we never guess sanitized filenames).
 */
export function strayDownload(s: { total: number; progress: number; speed: number }): boolean {
  return s.total > 0 && s.progress < 1 && s.speed > 0;
}

// Convert a throttle rate in KB/s to the bytes/sec webtorrent expects. 0 or a
// negative value means "no cap", which webtorrent encodes as -1.
export function kbpsToBytes(kbps: number): number {
  return kbps > 0 ? kbps * 1024 : -1;
}

const STRAY_TICKS = 2; // consecutive stray polls before flagging missing (~1s)

// How long (ms) the stray-download detector keeps ignoring a restored seed once
// webtorrent has checked its on-disk pieces. Nothing is downloaded during the
// check, but the moment it ends any piece that failed it is fetched from peers,
// which reads the same as a missing file. The check grows with the torrent: on
// a 24 GB seed a window counted from add time ran out long before the check
// did, and the repair that followed got a seed with its data on disk flagged
// missing. So the clock starts when the check ends (the engine's onReady), and
// the grace only has to cover that repair.
const SEED_GRACE_MS = 10_000;

const POLL_MS = 500;
const HISTORY_MAX = 500;

export interface AddInput {
  id: string;
  name: string;
  description?: string;
  magnet: string;
  source?: SourceId;
  sizeBytes?: number;
  seeders?: number;
}

export interface RestoreOptions {
  // Safe mode: the previous boot died while restoring (see bootguard.ts), so
  // bring every item back paused and start no engines. The list stays intact
  // and visible; the user resumes each item on their own terms.
  safe?: boolean;
}

export class DownloadQueue extends EventEmitter {
  private items = new Map<string, QueueItem>();
  private engine = new TorrentEngine();
  private poll: ReturnType<typeof setInterval> | null = null;
  private history: HistoryItem[] = [];
  private seeds = new Map<string, SeedItem>();
  private strayHits = new Map<string, number>();
  // When each seed's grace began; null while webtorrent is still checking a
  // restored seed's files on disk, before the clock has started.
  private seedStartedAt = new Map<string, number | null>();
  private trackers: string[] = [];

  // Extra announce URLs appended to every torrent added from now on.
  // Existing running torrents aren't retro-updated — the change takes effect
  // for the next add / resume / re-seed.
  setTrackers(trackers: string[]): void {
    this.trackers = trackers;
  }

  getItems(): QueueItem[] {
    return [...this.items.values()].sort((a, b) => b.addedAt - a.addedAt);
  }

  get activeCount(): number {
    let n = 0;
    // A conversion counts: it keeps the server awake (/api/busy) like a download does.
    for (const it of this.items.values()) {
      if (it.status === "downloading" || it.status === "converting") n++;
    }
    return n;
  }

  has(id: string): boolean {
    return this.items.has(id);
  }

  // Apply bandwidth caps in KB/s (0 = unlimited) to the engine — live for any
  // running torrents and remembered for future ones.
  setThrottle(downloadKbps: number, uploadKbps: number): void {
    this.engine.setLimits(kbpsToBytes(downloadKbps), kbpsToBytes(uploadKbps));
  }

  add(input: AddInput, dir: string): void {
    if (this.seeds.has(input.id)) {
      this.engine.remove(input.id);
      this.seeds.delete(input.id);
      this.strayHits.delete(input.id);
      this.seedStartedAt.delete(input.id);
      void this.persistSeeds();
    }
    const existing = this.items.get(input.id);
    if (existing && existing.status !== "failed") return;
    const item: QueueItem = existing
      ? { ...existing, status: "downloading", error: undefined, speed: 0 }
      : {
          id: input.id,
          name: input.name,
          description: input.description,
          source: input.source,
          magnet: input.magnet,
          dir,
          status: "downloading",
          progress: 0,
          totalBytes: input.sizeBytes ?? 0,
          downloadedBytes: 0,
          speed: 0,
          peers: 0,
          seeders: input.seeders,
          addedAt: Date.now(),
        };
    this.items.set(item.id, item);
    this.startEngine(item);
    this.ensurePoll();
    this.changed();
    void this.persist();
  }

  private startEngine(item: QueueItem): void {
    // Start from the stored .torrent metadata when we have it — no swarm
    // round-trip to fetch metadata we already hold. Same rule as startSeeding.
    const source = torrentMetaExists(item.id) ? torrentMetaPath(item.id) : item.magnet;
    // The magnet's own trackers ride along regardless of which source won.
    // A row merged from several sources carries all of their announce URLs
    // (see mergeMagnetTrackers), and a stored .torrent only knows the list it
    // shipped with, so passing them explicitly is what keeps that merge from
    // being undone on resume. webtorrent dedupes announce internally.
    const announce = [...(trackersOf(item.magnet) ?? []), ...this.trackers];
    try {
      this.engine.add(item.id, source, item.dir, this.engineHandlers(item.id), announce);
    } catch (e) {
      // engine.add routes webtorrent's own synchronous failures through
      // onError, so the only throw that reaches here is the client failing to
      // construct at all (a broken native module, a hostile environment). Fail
      // this one item instead of the caller, which is usually a whole restore.
      item.status = "failed";
      item.error = message(e);
      item.speed = 0;
      item.peers = 0;
    }
  }

  // One torrent serves an item across its whole life (download -> seed ->
  // missing), so the engine handlers are phase-aware: they look up the id in
  // `items` (still downloading) or `seeds` (finished, now seeding) and act on
  // whichever it currently is.
  private engineHandlers(id: string): AddHandlers {
    return {
      onMetadata: (meta) => {
        // Capture the .torrent metadata as soon as it arrives so a later re-seed
        // can verify the on-disk file locally (a bare magnet would have to
        // re-fetch this from the swarm, which fails for rare/dead torrents).
        if (meta.torrentFile) void saveTorrentMeta(id, meta.torrentFile);
        const it = this.items.get(id);
        if (!it) return; // the rest only matters while still downloading
        if (meta.name) it.name = meta.name;
        if (meta.total) it.totalBytes = meta.total;
        it.files = meta.files;
        it.relativeFilePaths = meta.filePaths;
        this.changed();
        void this.persist();
      },
      onReady: () => {
        // A restored seed's on-disk check just finished: start its grace clock.
        if (this.seedStartedAt.get(id) === null) this.seedStartedAt.set(id, Date.now());
      },
      onVerified: (times) => {
        // The torrent is whole on disk as of now: keep its files' modified
        // times with its history entry, so the next time this seed starts,
        // engine.add() can hand them back and skip the check while they still
        // match. No-op while the entry doesn't exist yet (e.g. a conversion
        // still has to run before this one is recorded).
        const h = this.history.find((x) => x.id === id);
        if (!h) return;
        h.fileTimes = times;
        void saveHistory(this.history).catch(() => {});
      },
      onDone: () => {
        const it = this.items.get(id);
        if (it) {
          // Download finished: record it and keep the torrent seeding.
          if (it.totalBytes) it.downloadedBytes = it.totalBytes;
          if (it.status !== "converting") void this.finish(it);
          return;
        }
        // A re-seed (restart / manual resume) passed verification: the file is
        // confirmed on disk, so clear stray-detection state and end its grace.
        if (this.seeds.has(id)) {
          this.strayHits.set(id, 0);
          this.seedStartedAt.delete(id);
        }
      },
      onError: (msg) => {
        const it = this.items.get(id);
        if (it) {
          it.status = "failed";
          it.error = msg;
          it.speed = 0;
          it.peers = 0;
          this.changed();
          void this.persist();
          this.maybeStopPoll();
          return;
        }
        const sd = this.seeds.get(id);
        if (sd) {
          sd.status = "missing";
          sd.uploadSpeed = 0;
          sd.peers = 0;
          this.seedStartedAt.delete(id);
          this.changed();
          void this.persistSeeds();
          this.maybeStopPoll();
        }
      },
    };
  }

  // Straightens a TV download's naming (see tvnaming.ts) before anything else runs, so a
  // renamed-away-from-junk show is what conversion and history both see: a messy top-level
  // folder gets renamed, and a loose episode with no wrapping folder gets moved into its
  // show's "Show/Season N" folder. Either one changes the path a currently-seeding torrent's
  // files live under, which breaks webtorrent's view of them, so the caller must stop seeding
  // once this returns true — same as a conversion that rewrites files in place.
  private async fixTvNaming(it: QueueItem): Promise<boolean> {
    const plan = planTvRename(it.relativeFilePaths ?? []);
    if (plan) {
      try {
        await renameTvFolder(it.dir, plan.topName, plan.cleanName);
      } catch (e) {
        console.error(`torlink: renaming ${plan.topName} to ${plan.cleanName} failed: ${e instanceof Error ? e.message : e}`);
        return false;
      }
      it.name = plan.cleanName;
      it.relativeFilePaths = renamedFilePaths(it.relativeFilePaths ?? [], plan.topName, plan.cleanName);
      void this.persist();
      return true;
    }
    const loose = planLooseEpisodeMove(it.relativeFilePaths ?? []);
    if (!loose) return false;
    let newPath: string;
    try {
      newPath = await moveLooseEpisode(it.dir, loose);
    } catch (e) {
      console.error(`torlink: moving ${loose.fileName} into ${loose.showName} failed: ${e instanceof Error ? e.message : e}`);
      return false;
    }
    it.name = loose.showName;
    it.relativeFilePaths = [newPath];
    void this.persist();
    return true;
  }

  // A finished download holding videos that aren't TV- and Infuse-ready .mp4 gets them converted first
  // (non-.mp4 originals deleted, .mp4 files rewritten in place); anything else, or no ffmpeg on this machine, completes now.
  private async finish(it: QueueItem): Promise<void> {
    const renamed = await this.fixTvNaming(it);
    const files = it.relativeFilePaths ?? [];
    const hasVideo = files.some((f) => isConvertibleVideo(f) || isMp4(f));
    const tools = hasVideo ? await findTools() : null;
    if (!tools) {
      if (hasVideo) console.error(`torlink: ffmpeg not found, leaving ${it.name} unconverted`);
      this.complete(it, renamed ? "none" : "live");
      return;
    }
    const checks = await Promise.all(files.map((f) => needsFix(tools, path.resolve(it.dir, f))));
    if (!checks.some(Boolean)) {
      this.complete(it, renamed ? "none" : "live");
      return;
    }
    await this.convert(it, renamed);
  }

  // Convert every non-.mp4 video in the download to .mp4, replacing the original. The
  // torrent stops first: once its files are rewritten it can no longer seed them.
  private async convert(it: QueueItem, renamed = false): Promise<void> {
    const tools = await findTools();
    if (!tools) {
      this.complete(it, renamed ? "none" : "live");
      return;
    }
    it.status = "converting";
    it.progress = 0;
    it.speed = 0;
    it.peers = 0;
    it.eta = undefined;
    this.engine.remove(it.id);
    this.changed();
    void this.persist();

    const rel = [...(it.relativeFilePaths ?? [])];
    const checks = await Promise.all(rel.map((f) => needsFix(tools, path.resolve(it.dir, f))));
    const videos = rel.flatMap((_, i) => (checks[i] ? [i] : []));
    let converted = 0;
    for (const [n, i] of videos.entries()) {
      const file = rel[i] ?? "";
      const input = path.resolve(it.dir, file);
      try {
        await serially(() =>
          convertToMp4(tools, input, (f) => {
            it.progress = Math.round(((n + f) / videos.length) * 100);
            this.changed();
          }),
        );
        rel[i] = mp4PathFor(file);
        converted++;
      } catch (e) {
        console.error(`torlink: converting ${input} to mp4 failed: ${e instanceof Error ? e.message : e}`);
      }
      it.relativeFilePaths = [...rel];
      void this.persist();
    }
    if (this.items.get(it.id) !== it) return; // cancelled meanwhile
    it.progress = 100;
    // Nothing changed on disk (every conversion failed) and no rename happened either: the
    // torrent's files are exactly as it declared them, so it can still seed them.
    this.complete(it, converted === 0 && !renamed ? "restart" : "none");
  }

  // `seed`: "live" adopts the running torrent as a seed, "restart" re-adds it to seed
  // (it was stopped), "none" doesn't seed (its files were converted away).
  private complete(it: QueueItem, seed: "live" | "restart" | "none" = "live"): void {
    this.recordHistory(it);
    this.items.delete(it.id);
    // Opt-out seeding: a finished download is already a complete, verified
    // torrent, so keep it alive and seeding instead of tearing it down.
    if (seed === "live") this.beginSeed(it);
    else if (seed === "restart" && this.history[0]?.id === it.id) this.startSeeding(this.history[0]);
    else deleteTorrentMeta(it.id);
    this.emit("completed", it.name);
    this.changed();
    void this.persist();
    this.maybeStopPoll();
  }

  // Adopt the just-finished download's live torrent as a seed in place: no
  // re-add, no re-verify (progress is already 1, so stray detection never
  // trips). Restart / manual resume go through startSeeding instead.
  private beginSeed(it: QueueItem): void {
    if (!it.magnet) return;
    this.seeds.set(it.id, {
      id: it.id,
      name: it.name,
      source: it.source,
      magnet: it.magnet,
      dir: it.dir,
      sizeBytes: it.totalBytes,
      status: "seeding",
      uploadSpeed: 0,
      uploaded: 0,
      peers: 0,
    });
    this.strayHits.set(it.id, 0);
    this.seedStartedAt.set(it.id, Date.now());
    this.ensurePoll();
    void this.persistSeeds();
  }

  private tick(): void {
    let any = false;
    for (const it of this.items.values()) {
      if (it.status !== "downloading") continue;
      const s = this.engine.stats(it.id);
      if (!s) continue;
      it.progress = Math.min(100, Math.round(s.progress * 100));
      it.downloadedBytes = s.downloaded;
      if (s.total) it.totalBytes = s.total;
      it.speed = s.speed;
      it.peers = s.peers;
      it.eta =
        s.timeRemaining > 0 && Number.isFinite(s.timeRemaining)
          ? s.timeRemaining / 1000
          : undefined;
      if (s.name) it.name = s.name;
      any = true;
    }
    const now = Date.now();
    for (const sd of this.seeds.values()) {
      if (sd.status !== "seeding") continue;
      const s = this.engine.stats(sd.id);
      if (!s) continue;
      // Safety-net: a seed that's pulling data has lost its files on disk. Give
      // it a couple of ticks (ignore a one-piece repair blip), then stop it and
      // flag missing, never re-download the whole thing.
      //
      // Skip seeds webtorrent is still checking (a null start) and seeds still
      // inside the grace after it: until then progress < 1 with downloadSpeed > 0
      // is perfectly normal.
      const started = this.seedStartedAt.get(sd.id);
      const age = started === null ? 0 : now - (started ?? 0);
      if (age > SEED_GRACE_MS && strayDownload(s)) {
        const hits = (this.strayHits.get(sd.id) ?? 0) + 1;
        this.strayHits.set(sd.id, hits);
        if (hits >= STRAY_TICKS) {
          this.engine.remove(sd.id);
          this.strayHits.delete(sd.id);
          this.seedStartedAt.delete(sd.id);
          sd.status = "missing";
          sd.uploadSpeed = 0;
          sd.peers = 0;
          void this.persistSeeds();
        }
        any = true;
        continue;
      }
      this.strayHits.set(sd.id, 0);
      sd.uploadSpeed = s.uploadSpeed;
      sd.uploaded = s.uploaded;
      sd.peers = s.peers;
      any = true;
    }
    if (any) this.changed();
  }

  private ensurePoll(): void {
    if (this.poll) return;
    this.poll = setInterval(() => this.tick(), POLL_MS);
    this.poll.unref();
  }

  private maybeStopPoll(): void {
    if (this.activeCount === 0 && this.seedingCount === 0 && this.poll) {
      clearInterval(this.poll);
      this.poll = null;
    }
  }

  pause(id: string): void {
    const it = this.items.get(id);
    if (!it || it.status !== "downloading") return;
    it.status = "paused";
    it.speed = 0;
    it.peers = 0;
    it.eta = undefined;
    this.engine.remove(id);
    this.changed();
    void this.persist();
    this.maybeStopPoll();
  }

  resume(id: string): void {
    const it = this.items.get(id);
    if (!it || it.status !== "paused") return;
    it.status = "downloading";
    this.startEngine(it);
    this.ensurePoll();
    this.changed();
    void this.persist();
  }

  togglePause(id: string): void {
    const it = this.items.get(id);
    if (!it) return;
    if (it.status === "downloading") this.pause(id);
    else if (it.status === "paused") this.resume(id);
  }

  cancel(id: string): void {
    const it = this.items.get(id);
    // A conversion is rewriting files on disk; let it finish instead of orphaning it.
    if (!it || it.status === "converting") return;
    this.engine.remove(id);
    this.items.delete(id);
    deleteTorrentMeta(id);
    this.changed();
    void this.persist();
    this.maybeStopPoll();
  }

  retry(id: string): void {
    const it = this.items.get(id);
    if (!it || it.status !== "failed") return;
    it.status = "downloading";
    it.error = undefined;
    this.startEngine(it);
    this.ensurePoll();
    this.changed();
    void this.persist();
  }

  retryFailed(): void {
    for (const it of [...this.items.values()]) {
      if (it.status === "failed") this.retry(it.id);
    }
  }

  getSeed(id: string): SeedItem | undefined {
    return this.seeds.get(id);
  }

  getSeeds(): SeedItem[] {
    return [...this.seeds.values()];
  }

  get seedingCount(): number {
    let n = 0;
    for (const s of this.seeds.values()) if (s.status === "seeding") n++;
    return n;
  }

  startSeeding(h: HistoryItem): void {
    if (this.seeds.get(h.id)?.status === "seeding") return;
    if (this.items.has(h.id)) return; // don't seed a file that's downloading

    const base: SeedItem = {
      id: h.id,
      name: h.name,
      source: h.source,
      magnet: h.magnet,
      dir: h.dir,
      sizeBytes: h.sizeBytes,
      status: "seeding",
      uploadSpeed: 0,
      uploaded: 0,
      peers: 0,
    };

    // Only hard guard we can make synchronously and portably: no magnet, no seed.
    // We do NOT guess the on-disk path (webtorrent sanitizes names per-OS); we
    // let it verify the real files and the poll safety-net flags a missing one.
    if (!h.magnet) {
      this.seeds.set(h.id, { ...base, status: "missing" });
      this.changed();
      void this.persistSeeds();
      return;
    }

    this.seeds.set(h.id, base);
    this.strayHits.set(h.id, 0);
    // No clock yet: the grace starts at onReady, after webtorrent has checked the
    // files on disk, however long a large torrent takes to get through that.
    this.seedStartedAt.set(h.id, null);
    // Seed from the stored .torrent metadata when we have it (verifies the local
    // file immediately, no swarm needed); fall back to the magnet otherwise.
    const source = torrentMetaExists(h.id) ? torrentMetaPath(h.id) : h.magnet;
    try {
      this.engine.add(h.id, source, h.dir, this.engineHandlers(h.id), this.trackers, h.fileTimes);
    } catch {
      // Same narrow case as startEngine: only a client that won't construct
      // lands here. Leave the seed paused so it stays visible and resumable.
      this.seeds.set(h.id, { ...base, status: "paused" });
      this.changed();
      void this.persistSeeds();
      return;
    }
    this.ensurePoll();
    this.changed();
    void this.persistSeeds();
  }

  stopSeeding(id: string): void {
    const s = this.seeds.get(id);
    if (!s) return;
    this.engine.remove(id);
    this.strayHits.delete(id);
    this.seedStartedAt.delete(id);
    if (s.status === "seeding") {
      s.status = "paused";
      s.uploadSpeed = 0;
      s.peers = 0;
    }
    this.changed();
    void this.persistSeeds();
    this.maybeStopPoll();
  }

  toggleSeeding(h: HistoryItem): void {
    if (this.seeds.get(h.id)?.status === "seeding") this.stopSeeding(h.id);
    else this.startSeeding(h);
  }

  restoreSeeds(records: SeedRecord[], opts: RestoreOptions = {}): void {
    for (const r of records) {
      const h = this.history.find((x) => x.id === r.id);
      if (!h) continue;
      // Respect the persisted choice: resume seeders, but leave a paused seed
      // paused (and visibly so) instead of auto-starting it. In safe mode even
      // seeders come back paused, since re-seeding also feeds the engine.
      if (r.status === "seeding" && !opts.safe) this.startSeeding(h);
      else this.restorePaused(h);
    }
    if (opts.safe) void this.persistSeeds();
  }

  // Rebuild a paused seed from history without touching the engine, so it shows
  // as paused and stays off until the user presses p to resume it.
  private restorePaused(h: HistoryItem): void {
    if (this.seeds.has(h.id)) return;
    this.seeds.set(h.id, {
      id: h.id,
      name: h.name,
      source: h.source,
      magnet: h.magnet,
      dir: h.dir,
      sizeBytes: h.sizeBytes,
      status: "paused",
      uploadSpeed: 0,
      uploaded: 0,
      peers: 0,
    });
    this.changed();
  }

  private seedRecords(): SeedRecord[] {
    const out: SeedRecord[] = [];
    for (const s of this.seeds.values()) {
      // "missing" is a runtime detection (file gone); persist it as paused so we
      // remember the user had it without auto-seeding a file that isn't there.
      if (s.status === "seeding") out.push({ id: s.id, status: "seeding" });
      else out.push({ id: s.id, status: "paused" });
    }
    return out;
  }

  private persistSeeds(): Promise<void> {
    return saveSeeds(this.seedRecords()).catch(() => {});
  }

  restore(items: QueueItem[], opts: RestoreOptions = {}): void {
    if (opts.safe) {
      // Engines stay cold: pause everything that would have started and keep
      // the rest as saved, then persist so the paused state is the new truth.
      for (const raw of items) {
        // A conversion cut short also stays put: it restarts when the item is resumed.
        if (raw.status === "downloading" || raw.status === "converting") raw.status = "paused";
        this.items.set(raw.id, raw);
      }
      this.changed();
      void this.persist();
      return;
    }
    for (const raw of items) {
      this.items.set(raw.id, raw);
      if (raw.status === "downloading") this.startEngine(raw);
      // A conversion cut short by a quit starts over (finished files are skipped).
      else if (raw.status === "converting") void this.convert(raw);
    }
    if (this.activeCount > 0) this.ensurePoll();
    this.changed();
  }

  restoreHistory(items: HistoryItem[]): void {
    this.history = items.slice(0, HISTORY_MAX);
  }

  getHistory(): HistoryItem[] {
    return this.history;
  }

  private recordHistory(it: QueueItem): void {
    const locations = resolveDownloadPaths(it.dir, it.relativeFilePaths ?? []);
    const rec: HistoryItem = {
      id: it.id,
      name: it.name,
      description: it.description,
      source: it.source,
      seeders: it.seeders,
      sizeBytes: it.totalBytes,
      magnet: it.magnet,
      dir: it.dir,
      ...locations,
      completedAt: Date.now(),
    };
    this.history = [rec, ...this.history.filter((h) => h.id !== it.id)].slice(0, HISTORY_MAX);
    void saveHistory(this.history).catch(() => {});
  }

  removeHistory(id: string): void {
    const next = this.history.filter((h) => h.id !== id);
    if (next.length === this.history.length) return;
    this.history = next;
    if (this.seeds.has(id)) {
      this.engine.remove(id);
      this.seeds.delete(id);
      this.strayHits.delete(id);
      this.seedStartedAt.delete(id);
      void this.persistSeeds();
      this.maybeStopPoll();
    }
    deleteTorrentMeta(id);
    void saveHistory(this.history).catch(() => {});
    this.changed();
  }

  clearHistory(): void {
    if (this.history.length === 0) return;
    for (const h of this.history) deleteTorrentMeta(h.id);
    this.history = [];
    if (this.seeds.size > 0) {
      for (const id of this.seeds.keys()) this.engine.remove(id);
      this.seeds.clear();
      this.strayHits.clear();
      this.seedStartedAt.clear();
      void this.persistSeeds();
      this.maybeStopPoll();
    }
    void saveHistory(this.history).catch(() => {});
    this.changed();
  }

  private changed(): void {
    this.emit("update");
  }

  private async persist(): Promise<void> {
    await saveQueue(this.getItems()).catch(() => {});
  }

  // Synchronously flush every state file from current memory. Used on quit so
  // nothing depends on in-flight async writes surviving the hard exit, and so
  // history / seeds can never be lost mid-write. Touches no engine state, so it
  // can never block shutdown.
  persistSync(): void {
    saveQueueSync(this.getItems());
    saveHistorySync(this.history);
    saveSeedsSync(this.seedRecords());
    // A clean flush doubles as proof this run did not die mid-restore, so the
    // crash-boot breaker stands down (see bootguard.ts).
    disarmBootMarker();
  }

  suspend(): void {
    // Keep active downloads as "downloading" so restore() resumes them on the
    // next launch (mirroring how seeds auto-restore); just zero the live stats.
    for (const it of this.items.values()) {
      if (it.status === "downloading") {
        it.speed = 0;
        it.peers = 0;
        it.eta = undefined;
      }
    }
    killConversions();
    this.persistSync();
    if (this.poll) {
      clearInterval(this.poll);
      this.poll = null;
    }
    this.engine.destroy();
  }
}
