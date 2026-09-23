import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import type { HistoryItem } from "../download/history";
import type { QueueItem } from "../download/types";
import { parseMagnet } from "../sources/magnet";
import { cleanText, truncate } from "../util/format";
import { footerHints } from "./keymap";
import { post, type ActionResponse } from "./api";
import { Footer } from "./components/Footer";
import { Downloads } from "./components/Downloads";
import { DownloadedTorrentDetail } from "./components/DownloadedTorrentDetail";
import { Seeding } from "./components/Seeding";
import { ErrorDetail } from "./components/ErrorDetail";
import { FolderPrompt } from "./components/FolderPrompt";
import { HelpOverlay } from "./components/HelpOverlay";
import { Rule } from "./components/Rule";
import { Results } from "./components/Results";
import { SettingsSheet, type SettingsTarget } from "./components/SettingsSheet";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { TabTitle } from "./components/TabTitle";
import { ThrottlePrompt } from "./components/ThrottlePrompt";
import { TrackersPrompt } from "./components/TrackersPrompt";
import { useServerState } from "./hooks/useServerState";
import { handleGlobalKey } from "./keyboard";
import { downloadDetailPath, overlayPath, overlayToPrompt, parseRoute, promptToOverlay, sectionPath } from "./routes";
import { Splash } from "./views/Splash";
import {
  StoreContext,
  type CaptureMode,
  type DownloadFocus,
  type Region,
  type Section,
  type SeedFocus,
  type StartDownloadInput,
  type Store,
  type View,
} from "./store";

type ThrottleDirection = "download" | "upload";
type Prompt = "folder" | "trackers" | ThrottleDirection;
type PendingDownload = Omit<StartDownloadInput, "dir" | "makeDefault" | "confirmTarget">;
type DownloadPostBody = PendingDownload & { dir?: string; makeDefault?: boolean };

function responseNotice(result: ActionResponse): string | null {
  return result.notice ?? result.error ?? null;
}

function pendingDownloadInput(input: StartDownloadInput): PendingDownload {
  const { confirmTarget: _confirmTarget, dir: _dir, makeDefault: _makeDefault, ...download } = input;
  return download;
}

function downloadPostBody(input: StartDownloadInput): DownloadPostBody {
  const download = pendingDownloadInput(input);
  return input.dir === undefined
    ? download
    : { ...download, dir: input.dir, makeDefault: input.makeDefault === true };
}

export function App({ children }: { children?: ReactNode } = {}) {
  const { state, completed, completedVersion } = useServerState();
  const location = useLocation();
  const navigate = useNavigate();
  const route = useMemo(
    () => parseRoute(location.pathname, location.search),
    [location.pathname, location.search],
  );
  const activeDownloadId = useRef(route.downloadId);
  activeDownloadId.current = route.downloadId;
  const { view, section, query } = route;
  const prompt = overlayToPrompt(route.overlay);
  const settingsOpen = route.overlay === "settings";
  const showHelp = route.overlay === "help";
  const [region, setRegion] = useState<Region>("content");
  const [captureMode, setCaptureMode] = useState<CaptureMode>("none");
  const [downloadFocus, setDownloadFocus] = useState<DownloadFocus | null>(null);
  const [seedFocus, setSeedFocus] = useState<SeedFocus | null>(null);
  const noticeSequence = useRef(0);
  const [noticeState, setNoticeState] = useState<{ text: string | null; sequence: number }>({
    text: null,
    sequence: 0,
  });
  const [errorItem, setErrorItem] = useState<QueueItem | null>(null);
  const [pendingDownload, setPendingDownload] = useState<PendingDownload | null>(null);
  const bootRedirectDone = useRef(false);

  useEffect(() => {
    if (route.redirect) navigate("/", { replace: true });
  }, [navigate, route.redirect]);

  useEffect(() => {
    if (!route.downloadId) return;
    setCaptureMode("esc");
    return () => setCaptureMode("none");
  }, [route.downloadId]);

  useEffect(() => {
    if (bootRedirectDone.current || !state) return;
    bootRedirectDone.current = true;
    const last = state.config.lastRoute ?? "";
    if (location.pathname !== "/" || !last) return;
    const url = new URL(last, "http://x");
    const target = parseRoute(url.pathname, url.search);
    if (target.view === "browser" && !target.redirect) {
      navigate(last, { replace: true });
    }
  }, [state, location.pathname, navigate]);

  useEffect(() => {
    if (view !== "browser") return;
    void post("/api/last-route", { path: sectionPath(section, query) });
  }, [view, section, query]);

  const go = useCallback((to: string): void => {
    if (to !== `${location.pathname}${location.search}`) navigate(to);
  }, [location.pathname, location.search, navigate]);

  const setView = useCallback((next: View): void => {
    go(next === "splash" ? "/" : sectionPath(section, query));
  }, [go, query, section]);

  const setSection = useCallback((next: Section): void => {
    go(sectionPath(next, query));
  }, [go, query]);

  const closeDownloadDetail = useCallback((): void => {
    go(sectionPath("downloads", query));
  }, [go, query]);

  const openDownloadDetail = useCallback((id: string): void => {
    go(downloadDetailPath(id));
  }, [go]);

  const setPrompt = useCallback((next: Prompt | null): void => {
    go(next ? overlayPath(section, promptToOverlay(next), query) : sectionPath(section, query));
  }, [go, query, section]);

  const setSettingsOpen = useCallback((open: boolean): void => {
    go(open ? overlayPath(section, "settings", query) : sectionPath(section, query));
  }, [go, query, section]);

  const setShowHelp = useCallback((show: boolean): void => {
    go(show ? overlayPath(section, "help", query) : sectionPath(section, query));
  }, [go, query, section]);

  const reserveNotice = useCallback((): number => {
    noticeSequence.current += 1;
    return noticeSequence.current;
  }, []);

  const publishReservedNotice = useCallback((sequence: number, text: string | null): void => {
    if (noticeSequence.current === sequence) setNoticeState({ text, sequence });
  }, []);

  const setNotice = useCallback((text: string | null): void => {
    const sequence = reserveNotice();
    setNoticeState({ text, sequence });
  }, [reserveNotice]);

  useEffect(() => {
    if (completed) setNotice(`✓ ${truncate(cleanText(completed), 40)}`);
  }, [completed, completedVersion, setNotice]);

  useEffect(() => {
    if (!noticeState.text) return;
    const { sequence } = noticeState;
    const timer = window.setTimeout(() => {
      setNoticeState((current) => current.sequence === sequence
        ? { text: null, sequence }
        : current);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [noticeState]);

  const runAction = useCallback(async (path: string, body?: unknown) => {
    const sequence = reserveNotice();
    const result = await post(path, body);
    publishReservedNotice(sequence, responseNotice(result));
    return result;
  }, [publishReservedNotice, reserveNotice]);

  const startDownload = useCallback((input: StartDownloadInput) => {
    if (input.confirmTarget) {
      setPendingDownload(pendingDownloadInput(input));
      setPrompt("folder");
      setRegion("content");
      return;
    }
    void runAction("/api/downloads", downloadPostBody(input));
    setSection("downloads");
    setRegion("content");
  }, [runAction, setPrompt, setSection]);

  const cancelFolderPrompt = useCallback(() => {
    setPendingDownload(null);
    setPrompt(null);
  }, [setPrompt]);

  const confirmDownloadTarget = useCallback((dir: string) => {
    if (!pendingDownload) {
      setPrompt(null);
      return;
    }
    void runAction("/api/downloads", { ...pendingDownload, dir, makeDefault: true }).then((result) => {
      if (!result.ok) return;
      setPendingDownload(null);
      setPrompt(null);
      setSection("downloads");
      setRegion("content");
    });
  }, [pendingDownload, runAction, setPrompt, setSection]);

  const cancelDownload = useCallback((id: string) => {
    void runAction(`/api/downloads/${encodeURIComponent(id)}/cancel`);
  }, [runAction]);

  const toggleDownload = useCallback((id: string, action: "pause" | "resume") => {
    void runAction(`/api/downloads/${encodeURIComponent(id)}/${action}`);
  }, [runAction]);

  const setShutdownWhenDone = useCallback((id: string, enabled: boolean) => {
    void runAction(`/api/downloads/${encodeURIComponent(id)}/shutdown-when-done`, { enabled });
  }, [runAction]);

  const retryFailed = useCallback(() => {
    for (const item of state?.queue ?? []) {
      if (item.status === "failed") void runAction(`/api/downloads/${encodeURIComponent(item.id)}/retry`);
    }
  }, [runAction, state?.queue]);

  const removeHistory = useCallback((id: string): Promise<ActionResponse> => {
    return runAction(`/api/history/${encodeURIComponent(id)}/delete`);
  }, [runAction]);

  const removeDownloadedItem = useCallback(async (item: HistoryItem): Promise<boolean> => {
    const result = await removeHistory(item.id);
    if (result.ok && activeDownloadId.current === item.id) closeDownloadDetail();
    return result.ok;
  }, [closeDownloadDetail, removeHistory]);

  const clearHistory = useCallback(() => {
    void runAction("/api/history/clear");
  }, [runAction]);

  const toggleSeed = useCallback((id: string, action: "pause" | "resume") => {
    void runAction(`/api/seeds/${encodeURIComponent(id)}/${action}`);
  }, [runAction]);

  const copyMagnet = useCallback((input: { name: string; magnet: string }) => {
    const sequence = reserveNotice();
    void (async () => {
      try {
        const clipboard = navigator.clipboard;
        if (typeof clipboard?.writeText !== "function") throw new Error("clipboard unavailable");
        await clipboard.writeText(input.magnet);
        publishReservedNotice(
          sequence,
          `Copied magnet: ${truncate(cleanText(input.magnet), 60)}`,
        );
      } catch {
        publishReservedNotice(
          sequence,
          `Couldn't copy magnet for ${truncate(cleanText(input.name), 32)}.`,
        );
      }
    })();
  }, [publishReservedNotice, reserveNotice]);

  const submitQuery = useCallback((raw: string) => {
    const nextQuery = raw.trim();
    if (nextQuery) {
      const magnet = parseMagnet(nextQuery);
      if (magnet) {
        startDownload({ id: magnet.infoHash, name: magnet.name, magnet: magnet.magnet });
        return;
      }
    }
    go(sectionPath(section === "downloads" ? "all" : section, nextQuery));
    setRegion("content");
  }, [go, section, startDownload]);

  const pasteFromClipboard = useCallback(async () => {
    const sequence = reserveNotice();
    let text: string;
    try {
      const clipboard = navigator.clipboard;
      if (typeof clipboard?.readText !== "function") throw new Error("clipboard unavailable");
      text = (await clipboard.readText()).trim();
    } catch {
      publishReservedNotice(sequence, "Clipboard is empty.");
      return;
    }
    if (!text) {
      publishReservedNotice(sequence, "Clipboard is empty.");
      return;
    }
    const found = text.match(/magnet:\?xt=urn:btih:[^\s"'<>]+/i)?.[0];
    const magnet = found ? parseMagnet(found) : null;
    if (magnet) {
      startDownload({ id: magnet.infoHash, name: magnet.name, magnet: magnet.magnet });
      return;
    }
    publishReservedNotice(sequence, "No magnet link on the clipboard.");
  }, [publishReservedNotice, reserveNotice, startDownload]);

  const submitFolder = useCallback((action: "use" | "remove", dir: string) => {
    void runAction("/api/config/folder", { action, dir }).then((result) => {
      if (result.ok) setPrompt(null);
    });
  }, [runAction, setPrompt]);

  const submitTrackers = useCallback((urls: string[]) => {
    setPrompt(null);
    void runAction("/api/config/trackers", { urls });
  }, [runAction, setPrompt]);

  const submitThrottle = useCallback((direction: ThrottleDirection, value: string) => {
    setPrompt(null);
    void runAction("/api/config/throttle", { direction, value });
  }, [runAction, setPrompt]);

  useEffect(() => {
    if (!state || view !== "browser") return;
    const onKeyDown = (event: KeyboardEvent): void => handleGlobalKey(event, {
      region,
      setRegion,
      setView,
      captureMode,
      editingPrompt: prompt !== null || settingsOpen,
      errorItem,
      clearErrorItem: () => setErrorItem(null),
      showHelp,
      setShowHelp,
      openFolder: () => setPrompt("folder"),
      openTrackers: () => setPrompt("trackers"),
      openThrottle: setPrompt,
      pasteMagnet: () => { void pasteFromClipboard(); },
    });
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    captureMode, errorItem, pasteFromClipboard, prompt, region, setPrompt, setShowHelp,
    setView, settingsOpen, showHelp, state, view,
  ]);

  const store = useMemo<Store | null>(() => state ? {
    config: state.config,
    state,
    view,
    setView,
    query,
    submitQuery,
    section,
    setSection,
    region: showHelp || prompt || errorItem || settingsOpen ? "help" : region,
    setRegion,
    captureMode,
    setCaptureMode,
    downloadFocus,
    setDownloadFocus,
    seedFocus,
    setSeedFocus,
    startDownload,
    cancelDownload,
    toggleDownload,
    setShutdownWhenDone,
    retryFailed,
    removeHistory,
    clearHistory,
    toggleSeed,
    copyMagnet,
    showError: setErrorItem,
    notice: noticeState.text,
    setNotice,
  } : null, [
    cancelDownload, captureMode, clearHistory, copyMagnet, downloadFocus, errorItem, noticeState.text,
    prompt, query, region, removeHistory, retryFailed, section, seedFocus, setNotice, setSection, setShutdownWhenDone,
    setView, settingsOpen, showHelp, startDownload, state, submitQuery, toggleDownload, toggleSeed, view,
  ]);

  const openSettings = useCallback((target: SettingsTarget): void => {
    go(overlayPath(section, promptToOverlay(target), query));
  }, [go, query, section]);

  if (!state || !store) {
    return <main className="splash" aria-live="polite">Starting torlink…</main>;
  }

  if (view === "splash") {
    return (
      <StoreContext.Provider value={store}>
        <main className="splash" data-view="splash"><Splash />{children}</main>
      </StoreContext.Provider>
    );
  }

  const downloadItem = route.downloadId
    ? state.history.find((item) => item.id === route.downloadId)
    : undefined;
  const downloadSeed = route.downloadId
    ? state.seeds.find((seed) => seed.id === route.downloadId)
    : undefined;
  const overlay = showHelp ? "help" : prompt ?? (errorItem ? "error" : settingsOpen ? "settings" : null);

  return (
    <StoreContext.Provider value={store}>
      <main className="app-shell" data-view="browser">
        <TabTitle />
        <header className="logo-row">
          {noticeState.text ? <span className="notice" role="status">{noticeState.text}</span> : null}
        </header>
        <Rule width={80} />
        {overlay ? (
          <section className="overlay-slot" data-overlay={overlay}>
            {errorItem ? <ErrorDetail
              item={errorItem}
              onClose={() => setErrorItem(null)}
              onRetry={() => { retryFailed(); setErrorItem(null); }}
            /> : null}
            {showHelp ? <HelpOverlay onClose={() => setShowHelp(false)} /> : null}
            {prompt === "folder" ? <FolderPrompt
              active={state.config.downloadDir}
              dirs={state.config.downloadDirs}
              mode={pendingDownload ? "download-confirm" : "settings"}
              onActivate={(dir) => submitFolder("use", dir)}
              onAdd={(dir) => submitFolder("use", dir)}
              onCancel={pendingDownload ? cancelFolderPrompt : () => setPrompt(null)}
              onConfirm={confirmDownloadTarget}
              onRemove={(dir) => submitFolder("remove", dir)}
              width={60}
            /> : null}
            {prompt === "trackers" ? <TrackersPrompt
              onCancel={() => setPrompt(null)}
              onSubmit={submitTrackers}
              value={state.config.trackers}
              width={60}
            /> : null}
            {settingsOpen ? <SettingsSheet
              onCancel={() => setSettingsOpen(false)}
              onSelect={openSettings}
            /> : null}
            {prompt === "download" || prompt === "upload" ? <ThrottlePrompt
              direction={prompt}
              onCancel={() => setPrompt(null)}
              onSubmit={(value) => submitThrottle(prompt, value)}
              value={String(prompt === "download" ? state.config.maxDownloadKbps : state.config.maxUploadKbps)}
              width={40}
            /> : null}
          </section>
        ) : null}
        <div className="workbench" hidden={overlay !== null}>
          <aside className="sidebar-slot" data-region="sidebar"><Sidebar /></aside>
          <section className="content-slot" data-region="content" data-section={section}>
            {children ?? (section === "downloads"
              ? route.downloadId
                ? <DownloadedTorrentDetail
                    item={downloadItem}
                    seed={downloadSeed}
                    publicBaseUrl={state.publicBaseUrl}
                    onBack={closeDownloadDetail}
                    onDownloadAgain={(item) => startDownload({
                      id: item.id,
                      name: item.name,
                      magnet: item.magnet,
                      source: item.source,
                      description: item.description,
                      sizeBytes: item.sizeBytes,
                      seeders: item.seeders,
                      dir: item.dir,
                      makeDefault: false,
                    })}
                    onRemove={removeDownloadedItem}
                  />
                : <Downloads onOpenHistory={openDownloadDetail} />
              : section === "seeding" ? <Seeding /> : <Results />)}
          </section>
        </div>
        <footer className="footer-slot" hidden={overlay !== null}>
          <Footer hints={footerHints(region, section, downloadFocus, seedFocus)} />
        </footer>
        <TabBar onOpenSettings={() => setSettingsOpen(true)} settingsOpen={settingsOpen} />
      </main>
    </StoreContext.Provider>
  );
}
