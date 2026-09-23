import { useEffect, useRef, useState, type RefObject } from "react";
import { cleanText, formatBytes, formatBytesPerSec, formatEtaShort, formatRelative, truncate } from "../../util/format";
import type { QueueItem } from "../../download/types";
import type { HistoryItem } from "../../download/history";
import { ICON } from "../theme";
import { isPlainShortcut } from "../keyboard";
import { wrapStep } from "../move";
import { useStore } from "../store";
import { Panel } from "./Panel";
import { ProgressBar } from "./ProgressBar";
import { RowActions, type RowAction } from "./RowActions";
import { UploadTorrentButton } from "./UploadTorrentButton";

const WIDTH = 80;

function seedCount(seeders: number | undefined): { text: string; tone: string } {
  if (typeof seeders !== "number") return { text: "-", tone: "dim" };
  return { text: String(seeders), tone: seeders > 0 ? "good" : "dim" };
}

function statusIcon(status: QueueItem["status"]): string {
  if (status === "failed") return ICON.error;
  if (status === "paused") return ICON.pause;
  return ICON.down;
}

function rightStats(item: QueueItem): string {
  const stats = statsText(item);
  return item.shutdownWhenDone ? `${ICON.power} ${stats}` : stats;
}

function statsText(item: QueueItem): string {
  if (item.status === "downloading") {
    const eta = item.eta ? `  ${formatEtaShort(item.eta)}` : "";
    return `${item.progress}%  ${formatBytesPerSec(item.speed) || "…"}  ${ICON.peer}${item.peers}${eta}`;
  }
  if (item.status === "paused") return `paused  ${item.progress}%`;
  return truncate(item.error || "failed", 28);
}

function hasMenu(item: QueueItem): boolean {
  return item.status === "downloading" || item.status === "paused";
}

function focusFor(item: QueueItem | undefined): "downloading" | "paused" | "failed" | null {
  if (item?.status === "downloading" || item?.status === "paused" || item?.status === "failed") return item.status;
  return null;
}

export function Downloads({ onOpenHistory }: { onOpenHistory(id: string): void }) {
  const { state, region, setRegion, setDownloadFocus, startDownload, cancelDownload, toggleDownload, setShutdownWhenDone, retryFailed, removeHistory, clearHistory, showError } = useStore();
  const active = state.queue;
  const recent = state.history;
  const total = active.length + recent.length;
  const [cursor, setCursor] = useState(0);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const menuScope = useRef<HTMLDivElement>(null);
  const focused = region === "content";
  const clamped = Math.min(cursor, Math.max(0, total - 1));
  const inActive = clamped < active.length;
  const activeItem = inActive ? active[clamped] : undefined;
  const recentItem = !inActive ? recent[clamped - active.length] : undefined;

  useEffect(() => {
    if (!focused || total === 0) {
      setDownloadFocus(null);
      return;
    }
    setDownloadFocus(inActive ? focusFor(activeItem) : "recent");
    return () => setDownloadFocus(null);
  }, [activeItem?.status, focused, inActive, setDownloadFocus, total]);

  useEffect(() => {
    const row = selectedRow.current;
    if (typeof row?.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  }, [clamped]);

  useEffect(() => {
    if (!menuId) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && menuScope.current?.contains(event.target)) return;
      setMenuId(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [menuId]);

  useEffect(() => {
    if (!focused || total === 0) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target;
      const element = target instanceof HTMLElement ? target : null;
      const tag = element?.tagName.toLowerCase();
      if (tag === "input" || tag === "textarea" || event.isComposing) return;
      if (element?.closest(".row-actions, .download-menu")) return;
      if (event.key === "Enter" && element?.closest(".download-recent-row")) return;
      if (!isPlainShortcut(event)) return;
      if (event.key === "ArrowUp" || event.key === "k") { event.preventDefault(); setCursor(wrapStep(clamped, -1, total)); return; }
      if (event.key === "ArrowDown" || event.key === "j") { event.preventDefault(); setCursor(wrapStep(clamped, 1, total)); return; }
      if (event.key === "f") { retryFailed(); return; }
      if (event.key === "x") { clearHistory(); return; }
      if (activeItem) {
        if (event.key === "c") cancelDownload(activeItem.id);
        else if (event.key === "p") toggleDownload(activeItem.id, activeItem.status === "paused" ? "resume" : "pause");
        else if (event.key === "Enter" && activeItem.status === "failed") { event.preventDefault(); showError(activeItem); }
      } else if (recentItem) {
        if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); onOpenHistory(recentItem.id); }
        else if (event.key === "d") startDownload({ id: recentItem.id, name: recentItem.name, magnet: recentItem.magnet, source: recentItem.source, description: recentItem.description, sizeBytes: recentItem.sizeBytes, seeders: recentItem.seeders, dir: recentItem.dir, makeDefault: false });
        else if (event.key === "c") void removeHistory(recentItem.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeItem, cancelDownload, clamped, clearHistory, focused, onOpenHistory, recentItem, removeHistory, retryFailed, showError, startDownload, toggleDownload, total]);

  const select = (index: number): void => { setCursor(index); setRegion("content"); };
  const toggleMenu = (item: QueueItem, index: number): void => {
    select(index);
    if (hasMenu(item)) setMenuId((current) => current === item.id ? null : item.id);
  };
  const openMenu = (item: QueueItem, index: number): void => {
    select(index);
    if (hasMenu(item)) setMenuId(item.id);
  };
  const enterActive = (item: QueueItem): void => {
    if (item.status === "failed") showError(item);
  };
  const downloadAgain = (item: HistoryItem): void => {
    startDownload({ id: item.id, name: item.name, magnet: item.magnet, source: item.source, description: item.description, sizeBytes: item.sizeBytes, seeders: item.seeders, dir: item.dir, makeDefault: false });
  };
  const activeActions = (item: QueueItem): RowAction[] => item.status === "failed"
    ? [
        { label: "error", onPress: () => showError(item) },
        { label: "retry", onPress: retryFailed },
        { label: "remove", tone: "bad", onPress: () => cancelDownload(item.id) },
      ]
    : [
        { label: item.status === "paused" ? "resume" : "pause", onPress: () => toggleDownload(item.id, item.status === "paused" ? "resume" : "pause") },
        { label: "cancel", tone: "bad", onPress: () => cancelDownload(item.id) },
      ];
  const recentActions = (item: HistoryItem): RowAction[] => [
    { label: "download again", onPress: () => downloadAgain(item) },
    { label: "remove", tone: "bad", onPress: () => { void removeHistory(item.id); } },
  ];

  return <div className="col downloads-view">
    <Panel title="downloads" width={WIDTH} focused={focused} count={active.length ? `(${active.length})` : undefined} action={<UploadTorrentButton />}>
      {total === 0 ? <span className="dim">No downloads yet. Find something and press d to grab it.</span> : <div className="col downloads-list">
        {active.map((item, index) => {
          const selected = index === clamped;
          const menuOpen = menuId === item.id && hasMenu(item);
          return <div className="col download-item" key={item.id} ref={menuOpen ? menuScope : undefined}>
            <ActiveRow item={item} selected={selected} focused={focused} rowRef={selected ? selectedRow : undefined} onSelect={() => toggleMenu(item, index)} onMenu={() => openMenu(item, index)} onEnter={enterActive} />
            {menuOpen ? <DownloadMenu item={item} onToggle={(enabled) => setShutdownWhenDone(item.id, enabled)} onClose={() => setMenuId(null)} /> : null}
            {selected && focused ? <RowActions actions={activeActions(item)} label="Download actions" /> : null}
          </div>;
        })}
        {recent.length ? <span className="row recent-title-row">
          <span className="dim">{`Recently downloaded${recent.length > 1 ? `  (${recent.length})` : ""}`}</span>
          <button className="ghost-button" onClick={clearHistory} type="button">clear all</button>
        </span> : null}
        {recent.map((item, index) => {
          const selected = active.length + index === clamped;
          return <div className="col" key={item.id}>
            <RecentRow item={item} selected={selected} focused={focused} rowRef={selected ? selectedRow : undefined} onSelect={() => select(active.length + index)} onEnter={() => onOpenHistory(item.id)} />
            {selected && focused ? <RowActions actions={recentActions(item)} label="Recent download actions" /> : null}
          </div>;
        })}
      </div>}
    </Panel>
  </div>;
}

function DownloadMenu({ item, onToggle, onClose }: { item: QueueItem; onToggle(enabled: boolean): void; onClose(): void }) {
  return <div aria-label="Download options" className="download-menu" role="menu" onKeyDown={(event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }}>
    <label className="download-menu-item">
      <input checked={item.shutdownWhenDone === true} onChange={(event) => onToggle(event.currentTarget.checked)} role="menuitemcheckbox" type="checkbox" />
      <span>shutdown server when done</span>
    </label>
  </div>;
}

function ActiveRow({ item, selected, focused, rowRef, onSelect, onMenu, onEnter }: { item: QueueItem; selected: boolean; focused: boolean; rowRef?: RefObject<HTMLButtonElement | null>; onSelect(): void; onMenu(): void; onEnter(item: QueueItem): void }) {
  const seeds = seedCount(item.seeders);
  const tone = item.status === "failed" ? "bad" : item.status === "paused" ? "dim" : "accent";
  return <button ref={rowRef} className={`download-row ${selected && focused ? "selected" : ""} ${item.status === "paused" ? "download-paused" : ""}`} aria-selected={selected} onClick={onSelect} onContextMenu={(event) => { if (hasMenu(item)) event.preventDefault(); onMenu(); }} onDoubleClick={() => onEnter(item)} type="button">
    <span className="accent">{selected && focused ? ICON.pointer : ""}</span><span className={tone}>{statusIcon(item.status)}</span><span className={`trunc ${selected && focused ? "accent b" : "dim"}`}>{cleanText(item.name)}</span><span className="dim">{item.totalBytes > 0 ? formatBytes(item.totalBytes) : "-"}</span><span className={seeds.tone}>{seeds.text}</span>
    <span className="download-progress"><ProgressBar pct={item.progress} width={24} animate={item.status === "downloading"} /></span><span className="dim trunc">{rightStats(item)}</span>
  </button>;
}

function RecentRow({ item, selected, focused, rowRef, onSelect, onEnter }: { item: HistoryItem; selected: boolean; focused: boolean; rowRef?: RefObject<HTMLButtonElement | null>; onSelect(): void; onEnter(item: HistoryItem): void }) {
  const seeds = seedCount(item.seeders);
  return <button ref={rowRef} className={`download-row download-recent-row ${selected && focused ? "selected" : ""}`} aria-selected={selected} onClick={() => { onSelect(); onEnter(item); }} onKeyDown={(event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    onSelect();
    onEnter(item);
  }} type="button">
    <span className="accent">{selected && focused ? ICON.pointer : ""}</span><span className="good">{ICON.done}</span><span className={`trunc ${selected && focused ? "accent b" : "dim"}`}>{cleanText(item.name)}</span><span className="dim">{item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : "-"}</span><span className="dim">{formatRelative(item.completedAt / 1000) || "-"}</span><span className={seeds.tone}>{seeds.text}</span>
  </button>;
}
