export interface ActionResponse {
  ok: boolean;
  notice?: string;
  error?: string;
}

export async function post(path: string, body?: unknown): Promise<ActionResponse> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as ActionResponse;
    return { ok: res.ok && data.ok !== false, notice: data.notice, error: data.error };
  } catch {
    return { ok: false, error: "torlink server unreachable" };
  }
}

export type TorrentUploadResponse =
  | { ok: true; kind: "parsed"; id: string; name: string; magnet: string; sizeBytes?: number }
  | { ok: true; kind: "duplicate"; where: "queue" | "seeding" | "history"; name: string }
  | { ok: false; error: string };

interface TorrentUploadBody {
  ok?: boolean;
  error?: string;
  duplicate?: "queue" | "seeding" | "history";
  id?: string;
  name?: string;
  magnet?: string;
  sizeBytes?: number;
}

const UPLOAD_FAILED = "Couldn't read that .torrent file.";

export async function uploadTorrent(file: File): Promise<TorrentUploadResponse> {
  try {
    const res = await fetch("/api/torrents", {
      method: "POST",
      headers: { "content-type": "application/x-bittorrent" },
      body: file,
    });
    const data = (await res.json().catch(() => ({}))) as TorrentUploadBody;

    if (!res.ok) {
      const error = res.status === 400 && data.error === "Not a valid .torrent file"
        ? data.error
        : res.status === 413 && data.error === "payload too large"
          ? data.error
          : UPLOAD_FAILED;
      return { ok: false, error };
    }
    if (data.ok === false) return { ok: false, error: UPLOAD_FAILED };
    if (data.duplicate) {
      return { ok: true, kind: "duplicate", where: data.duplicate, name: data.name ?? "" };
    }
    if (!data.id || !data.magnet) return { ok: false, error: UPLOAD_FAILED };

    return {
      ok: true,
      kind: "parsed",
      id: data.id,
      name: data.name ?? data.id,
      magnet: data.magnet,
      sizeBytes: data.sizeBytes,
    };
  } catch {
    return { ok: false, error: UPLOAD_FAILED };
  }
}
