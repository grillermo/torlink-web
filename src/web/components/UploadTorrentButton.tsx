import { useRef, useState, type ChangeEvent } from "react";
import { uploadTorrent, type TorrentUploadResponse } from "../api";
import { useStore } from "../store";

const DUPLICATE_NOTICE: Record<"queue" | "seeding" | "history", string> = {
  queue: "Already downloading",
  seeding: "Already seeding",
  history: "Already downloaded",
};

export function UploadTorrentButton() {
  const { startDownload, setNotice } = useStore();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const apply = (result: TorrentUploadResponse): void => {
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    if (result.kind === "duplicate") {
      setNotice(`${DUPLICATE_NOTICE[result.where]}: ${result.name}`);
      return;
    }
    startDownload({
      id: result.id,
      name: result.name,
      magnet: result.magnet,
      sizeBytes: result.sizeBytes,
      confirmTarget: true,
    });
  };

  const onPick = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy(true);
    void uploadTorrent(file).then(apply).finally(() => setBusy(false));
  };

  return <>
    <input
      accept=".torrent,application/x-bittorrent"
      aria-hidden="true"
      className="visually-hidden"
      onChange={onPick}
      ref={input}
      tabIndex={-1}
      type="file"
    />
    <button
      className="ghost-button"
      disabled={busy}
      onClick={() => input.current?.click()}
      type="button"
    >
      ⬆ .torrent
    </button>
  </>;
}
