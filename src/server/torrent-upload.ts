import type { Buffer } from "node:buffer";
import parseTorrent, { toMagnetURI } from "parse-torrent";
import { saveTorrentMeta } from "../download/persist";
import type { DownloadQueue } from "../download/queue";

export type TorrentUploadResult =
  | { kind: "invalid" }
  | { kind: "duplicate"; where: "queue" | "seeding" | "history"; name: string }
  | { kind: "parsed"; id: string; name: string; magnet: string; sizeBytes?: number };

interface ParsedTorrent {
  infoHash?: string;
  info?: unknown;
  name?: string;
  length?: number;
}

// Where an id is already known, if anywhere. Order matters: an active download
// outranks a seed, which outranks a finished history entry.
function findDuplicate(id: string, queue: DownloadQueue): "queue" | "seeding" | "history" | null {
  if (queue.has(id)) return "queue";
  if (queue.getSeed(id)) return "seeding";
  if (queue.getHistory().some((item) => item.id === id)) return "history";
  return null;
}

// Parse raw .torrent bytes into something `POST /api/downloads` accepts. Caches
// the file in the per-torrent metadata store so the download starts from local
// metadata instead of re-fetching it from the swarm. Starts nothing itself.
export async function ingestTorrentFile(
  bytes: Buffer,
  queue: DownloadQueue,
): Promise<TorrentUploadResult> {
  let parsed: ParsedTorrent;
  try {
    parsed = (await parseTorrent(bytes)) as ParsedTorrent;
  } catch {
    return { kind: "invalid" };
  }
  if (!parsed.infoHash || !parsed.info) return { kind: "invalid" };

  const id = parsed.infoHash;
  const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name : id;

  const where = findDuplicate(id, queue);
  if (where) return { kind: "duplicate", where, name };

  await saveTorrentMeta(id, bytes);

  return {
    kind: "parsed",
    id,
    name,
    // Carries the announce list from the file, so the magnet is a real fallback
    // if the cached metadata ever goes missing.
    magnet: toMagnetURI(parsed as Parameters<typeof toMagnetURI>[0]),
    sizeBytes: typeof parsed.length === "number" ? parsed.length : undefined,
  };
}
