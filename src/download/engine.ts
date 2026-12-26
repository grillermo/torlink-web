import WebTorrent, { type Torrent } from "webtorrent";

export interface TorrentProgress {
  progress: number;
  downloaded: number;
  total: number;
  speed: number;
  uploadSpeed: number;
  uploaded: number;
  peers: number;
  timeRemaining: number;
  name: string;
}

export interface TorrentMeta {
  name: string;
  total: number;
  files: number;
  filePaths: string[];
  // The .torrent metadata (piece hashes), available once metadata arrives. We
  // persist it so a later re-seed can verify the on-disk file without having to
  // re-fetch metadata from the swarm (which a bare magnet would require).
  torrentFile?: Uint8Array;
}

export interface AddHandlers {
  onMetadata?: (meta: TorrentMeta) => void;
  // webtorrent has checked any pieces already on disk against their hashes and
  // the torrent is ready to trade. On a large seed that check runs for minutes.
  onReady?: () => void;
  onDone?: () => void;
  // The torrent is whole, and this is when each of its files was last modified
  // (fileTimes). Handed back on a later add, the times spare it the check.
  onVerified?: (times: number[]) => void;
  onError?: (message: string) => void;
}

export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Modified times can stand in for a check only when every file has one:
// webtorrent reads a missing file's time as undefined, and would take a gap in
// the list for that file's match.
const allTimes = (times: unknown): times is number[] =>
  Array.isArray(times) && times.length > 0 && Array.from(times).every(Number.isFinite);

// When each of a torrent's files was last modified, in webtorrent's own order
// and by its own reckoning, since webtorrent is what compares them on the next
// start (its fileModtimes option). Null unless every file is there.
export function fileTimes(torrent: Torrent): Promise<number[] | null> {
  return new Promise((resolve) => {
    try {
      torrent.getFileModtimes((err, times) =>
        resolve(!err && times.length === torrent.files.length && allTimes(times) ? times : null),
      );
    } catch {
      resolve(null);
    }
  });
}

// A pending add(), waiting its turn to be checked against the disk (see
// `checking` on TorrentEngine).
interface PendingAdd {
  source: string;
  dir: string;
  handlers: AddHandlers;
  announce?: string[];
  whole?: number[];
}

export class TorrentEngine {
  private client: WebTorrent | null = null;
  private torrents = new Map<string, Torrent>();
  // Bandwidth caps in bytes/sec; -1 means unlimited. Applied to the client at
  // creation and, once it exists, live via throttleDownload/throttleUpload.
  private downloadLimit = -1;
  private uploadLimit = -1;
  // A seed is checked against the disk as it attaches, and that hashing runs
  // on this thread, the window's own. So one seed is checked at a time:
  // `checking` has the turn and `waiting` holds the rest in order (with the
  // add() args they'll attach with), which keeps a key press a couple of
  // pieces away however many seeds start together.
  private waiting: string[] = [];
  private pending = new Map<string, PendingAdd>();
  private checking: string | null = null;

  private ensureClient(): WebTorrent {
    if (!this.client) {
      // On macOS, mDNSResponder occupies UDP port 5350 — the NAT-PMP
      // client port. Binding it fails asynchronously with EADDRINUSE,
      // and since the PMP client is a raw EventEmitter with no error
      // listener, the error surfaces as an uncaughtException that kills
      // the app the moment a download starts. NAT-PMP can never succeed
      // on macOS because the port is permanently taken, so disable it
      // and let UPnP handle NAT traversal instead.
      //
      // TORLINK_NO_UTP turns uTP off. It stays on by default, the way every
      // major client ships it. Up to webtorrent 2.8.5, lib/torrent.js dialed
      // every outgoing uTP peer through the module-level `UTP.connect`, which
      // bound a fresh UDP socket (plus a 20 ms utp-native timer) per peer, and
      // a peer destroyed while still in the dial queue was dialed anyway with
      // nothing left to close it. Sockets then grew with peer churn until the
      // port pool or buffer space ran out (WSAENOBUFS, #185), or a 10-day
      // daemon sat on ~1000 dead sockets with no torrents at all (#205).
      // webtorrent 3 (webtorrent/webtorrent#3019) dials over the one listening
      // uTP socket instead, which is why the dependency is on 3.x. The opt-out
      // stays for anyone who wants TCP-only peers.
      //
      // webtorrent 3 opens every outgoing peer with an encrypted handshake by
      // default, which plaintext-only peers (torlink 1.10 among them) refuse.
      // webtorrent 2 never encrypted, so neither does this.
      this.client = new WebTorrent({
        secure: 0,
        downloadLimit: this.downloadLimit,
        uploadLimit: this.uploadLimit,
        ...(process.env.TORLINK_NO_UTP ? { utp: false } : {}),
        ...(process.platform === "darwin" ? { natPmp: false } : {}),
      });
      this.client.on("error", () => {});
    }
    return this.client;
  }

  // Set the download/upload caps (bytes/sec, -1 = unlimited). Takes effect
  // immediately on a running client and is remembered for the next one.
  setLimits(downloadBytes: number, uploadBytes: number): void {
    this.downloadLimit = downloadBytes;
    this.uploadLimit = uploadBytes;
    if (this.client) {
      this.client.throttleDownload(downloadBytes);
      this.client.throttleUpload(uploadBytes);
    }
  }

  // Current caps in bytes/sec (-1 = unlimited); for diagnostics and tests.
  currentLimits(): { download: number; upload: number } {
    return { download: this.downloadLimit, upload: this.uploadLimit };
  }

  // The seed whose turn it was is through its check, or gone: the next one
  // waiting starts. There is no synchronous caller left to catch a client that
  // will not construct here, so that failure is routed through onError like
  // any other, instead of thrown (unlike add()'s own, immediate attempt).
  private checked(id: string): void {
    if (this.checking !== id) return;
    this.checking = null;
    while (this.checking === null) {
      const next = this.waiting.shift();
      if (next === undefined) return;
      const pending = this.pending.get(next);
      this.pending.delete(next);
      if (!pending) continue;
      let client: WebTorrent;
      try {
        client = this.ensureClient();
      } catch (e) {
        pending.handlers.onError?.(message(e));
        continue;
      }
      this.attach(next, pending, client);
    }
  }

  // `source` is a magnet URI, an infoHash, or a path to a .torrent file. Seeding
  // an existing file passes the stored .torrent path so webtorrent can verify it
  // locally instead of re-fetching metadata from the swarm.
  // `announce` supplements whatever trackers are already in the source URI;
  // webtorrent dedupes internally. `whole` is a seed's files' last-modified
  // times as of the last check it passed (from a previous onVerified); while
  // they still hold, webtorrent trusts the files on disk instead of hashing
  // them all. Seeds that have one wait their turn so their checks (which run
  // on this thread) never stack up; a plain download attaches at once.
  add(
    id: string,
    source: string,
    dir: string,
    handlers: AddHandlers,
    announce?: string[],
    whole?: number[],
  ): void {
    const pending: PendingAdd = {
      source,
      dir,
      handlers,
      ...(announce && announce.length > 0 ? { announce } : {}),
      ...(whole && allTimes(whole) ? { whole } : {}),
    };
    if (pending.whole && this.checking !== null && this.checking !== id) {
      this.pending.set(id, pending);
      if (!this.waiting.includes(id)) this.waiting.push(id);
      return;
    }
    // Unguarded, as before: a client that will not construct throws here, on
    // the caller's stack, and the queue fails that one item and moves on.
    const client = this.ensureClient();
    this.attach(id, pending, client);
  }

  private attach(id: string, pending: PendingAdd, client: WebTorrent): void {
    const { source, dir, handlers, announce, whole } = pending;
    const existing = this.torrents.get(id);
    if (existing) {
      this.torrents.delete(id);
      try {
        existing.destroy();
      } catch {}
    }

    const opts = {
      path: dir,
      ...(announce && announce.length > 0 ? { announce } : {}),
      ...(whole?.length ? { fileModtimes: whole } : {}),
    };
    let torrent: Torrent;
    try {
      torrent = client.add(source, opts);
    } catch (e) {
      handlers.onError?.(message(e));
      this.checked(id);
      return;
    }
    this.torrents.set(id, torrent);
    // Only a start from the stored .torrent holds the turn. From a magnet
    // there is nothing to check until the swarm sends the metadata, which may
    // be never, and every seed behind it would wait as long.
    if (whole && !/^magnet:/i.test(source)) this.checking = id;
    else this.checked(id);

    torrent.on("metadata", () => {
      handlers.onMetadata?.({
        name: torrent.name,
        total: torrent.length,
        files: torrent.files?.length ?? 0,
        filePaths: torrent.files?.map((file) => file.path) ?? [],
        torrentFile: torrent.torrentFile,
      });
    });
    torrent.on("ready", () => {
      handlers.onReady?.();
      if (this.torrents.get(id) === torrent) this.checked(id);
    });
    torrent.on("done", () => {
      // A finished torrent is a complete, verified torrent: keep it alive so it
      // can seed. The queue owns its lifetime from here (remove/destroy).
      handlers.onDone?.();
      // And a seed to this engine from here on, whatever it was added as.
      void fileTimes(torrent).then((times) => {
        if (!times || this.torrents.get(id) !== torrent) return;
        handlers.onVerified?.(times);
      });
    });
    torrent.on("error", (err: unknown) => {
      handlers.onError?.(message(err));
      if (this.torrents.get(id) === torrent) {
        this.torrents.delete(id);
        this.checked(id);
      }
      try {
        torrent.destroy();
      } catch {}
    });
  }

  // The TCP port the client accepts incoming peers on (diagnostics / tests).
  listenPort(): number | null {
    return this.client?.torrentPort ?? null;
  }

  stats(id: string): TorrentProgress | null {
    const t = this.torrents.get(id);
    if (!t) return null;

    let progress = 0;
    let downloaded = 0;
    let total = 0;
    let speed = 0;
    let uploadSpeed = 0;
    let uploaded = 0;
    let peers = 0;
    let timeRemaining = Infinity;
    let name = "";

    try {
      progress = t.progress || 0;
      downloaded = t.downloaded || 0;
      total = t.length || 0;
      speed = t.downloadSpeed || 0;
      uploadSpeed = t.uploadSpeed || 0;
      uploaded = t.uploaded || 0;
      peers = t.numPeers || 0;
      timeRemaining = typeof t.timeRemaining === "number" && !isNaN(t.timeRemaining) ? t.timeRemaining : Infinity;
      name = t.name || "";
    } catch {
      // Every stat is read inside this try on purpose: webtorrent getters can
      // throw before metadata parses and on a torrent in an error state, and
      // stats() runs from the poll interval, where an escaping throw is an
      // uncaught exception. Partial numbers beat a dead poller.
    }

    return {
      progress,
      downloaded,
      total,
      speed,
      uploadSpeed,
      uploaded,
      peers,
      timeRemaining,
      name,
    };
  }

  remove(id: string): void {
    const t = this.torrents.get(id);
    this.torrents.delete(id);
    if (t) {
      try {
        t.destroy();
      } catch {}
    }
    this.pending.delete(id);
    this.waiting = this.waiting.filter((waiting) => waiting !== id);
    this.checked(id);
  }

  destroy(): void {
    this.torrents.clear();
    this.waiting = [];
    this.pending.clear();
    this.checking = null;
    // Never block shutdown on webtorrent's async teardown: hand off the client
    // destroy to a later tick and let the OS reclaim sockets if we exit first.
    const client = this.client;
    this.client = null;
    if (client) {
      setImmediate(() => {
        try {
          client.destroy();
        } catch {}
      });
    }
  }
}
