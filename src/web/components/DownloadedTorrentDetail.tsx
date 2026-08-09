import { useEffect, type ReactNode } from "react";
import type { HistoryItem } from "../../download/history";
import type { SeedItem } from "../../download/types";
import { cleanText, formatBytes, formatBytesPerSec, formatRelative } from "../../util/format";
import { isPlainShortcut } from "../keyboard";
import { downloadFileUrl } from "../routes";
import { Panel } from "./Panel";
import { RowActions } from "./RowActions";
import { Rule } from "./Rule";

export interface DownloadedTorrentDetailProps {
  item?: HistoryItem;
  seed?: SeedItem;
  publicBaseUrl?: string;
  onBack(): void;
  onDownloadAgain(item: HistoryItem): void;
  onRemove(item: HistoryItem): Promise<boolean>;
}

const LEGACY_PATH_COPY = "Unavailable for downloads completed before path tracking";

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="download-detail-row">
    <span className="dim download-detail-label">{label}</span>
    <span className="download-detail-value">{children}</span>
  </div>;
}

export function DownloadedTorrentDetail({
  item,
  seed,
  publicBaseUrl,
  onBack,
  onDownloadAgain,
  onRemove,
}: DownloadedTorrentDetailProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.shiftKey || !isPlainShortcut(event)) return;
      event.preventDefault();
      onBack();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onBack]);

  if (!item) {
    return <div className="download-detail">
      <Panel title="download details" width={80}>
        <strong>Download not found</strong>
        <RowActions actions={[{ label: "back", onPress: onBack }]} label="Download detail actions" />
      </Panel>
    </div>;
  }

  const completed = formatRelative(item.completedAt / 1000) || "unknown";

  return <div className="download-detail">
    <Panel title="download details" width={80}>
      <div className="col">
        <div className="row download-detail-header">
          <strong>{cleanText(item.name)}</strong>
          <span className={seed?.status === "seeding" ? "good" : "dim"}>
            {seed?.status ?? "completed"}
          </span>
        </div>

        <Rule width={76} />
        <DetailRow label="Source">{item.source ?? "unknown"}</DetailRow>
        <DetailRow label="ID">{item.id}</DetailRow>
        <DetailRow label="Size">{formatBytes(item.sizeBytes)}</DetailRow>
        <DetailRow label="Seeders">{item.seeders ?? "unknown"}</DetailRow>
        <DetailRow label="Files">{item.filePaths?.length ?? "unknown"}</DetailRow>
        <DetailRow label="Completed">{completed}</DetailRow>
        <DetailRow label="Magnet">{item.magnet}</DetailRow>

        {seed ? <>
          <Rule width={76} />
          <DetailRow label="Status">{seed.status}</DetailRow>
          <DetailRow label="Upload speed">{formatBytesPerSec(seed.uploadSpeed) || "0 B/s"}</DetailRow>
          <DetailRow label="Uploaded">{formatBytes(seed.uploaded)}</DetailRow>
          <DetailRow label="Peers">{seed.peers}</DetailRow>
        </> : null}

        <Rule width={76} />
        <strong>Description</strong>
        <p className="download-detail-description">
          {item.description ? cleanText(item.description) : "No description available."}
        </p>

        <strong>Paths</strong>
        <DetailRow label="Base folder">{item.dir}</DetailRow>
        <DetailRow label="Root">{item.rootPath ?? LEGACY_PATH_COPY}</DetailRow>
        <DetailRow label="Files">
          {item.filePaths ? <ol className="download-detail-files">
            {item.filePaths.map((filePath, index) => <li className="download-detail-path" key={`${index}:${filePath}`}>
              <span>{filePath}</span>{" "}
              <a href={downloadFileUrl(publicBaseUrl ?? "https://localhost", item.id, index)}>
                download to this device
              </a>
            </li>)}
          </ol> : LEGACY_PATH_COPY}
        </DetailRow>

        <RowActions actions={[
          { label: "download again", onPress: () => onDownloadAgain(item) },
          { label: "remove", tone: "bad", onPress: () => { void onRemove(item); } },
          { label: "back", onPress: onBack },
        ]} label="Download detail actions" />
      </div>
    </Panel>
  </div>;
}
