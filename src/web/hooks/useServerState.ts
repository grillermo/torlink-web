import { useEffect, useState } from "react";
import type { AppState } from "../../server/state";

// The browser reconnects a dropped event stream by itself, but gives up for good when the
// reconnect is refused. That is what happens when torlink-wake (wake/) has put the server to
// sleep: it answers the stream with 503 and does not wake for it, so a forgotten tab doesn't keep
// the server up. Once someone uses the tab again, a plain request wakes the server and the
// stream is reopened.
const REVIVE_EVENTS = ["focus", "pointerdown", "keydown"] as const;

export function useServerState(): {
  state: AppState | null;
  completed: string | null;
  completedVersion: number;
} {
  const [state, setState] = useState<AppState | null>(null);
  const [completed, setCompleted] = useState<string | null>(null);
  const [completedVersion, setCompletedVersion] = useState(0);

  useEffect(() => {
    let es: EventSource;
    let disposed = false;
    let reviving = false;

    const open = (): void => {
      es = new EventSource("/api/events");
      es.addEventListener("state", (e) => {
        try {
          setState(JSON.parse((e as MessageEvent).data) as AppState);
        } catch {
          // Ignore malformed event data and keep the most recent valid state.
        }
      });
      es.addEventListener("completed", (e) => {
        try {
          const data = JSON.parse((e as MessageEvent).data) as { name?: unknown };
          if (typeof data.name === "string") {
            setCompleted(data.name);
            setCompletedVersion((version) => version + 1);
          }
        } catch {
          // Ignore malformed event data.
        }
      });
    };

    const revive = (): void => {
      if (disposed || reviving || es.readyState !== EventSource.CLOSED) return;
      if (document.visibilityState === "hidden") return;
      reviving = true;
      void fetch("/api/busy", { cache: "no-store" })
        .catch(() => undefined)
        .finally(() => {
          reviving = false;
          if (!disposed && es.readyState === EventSource.CLOSED) open();
        });
    };

    open();
    for (const type of REVIVE_EVENTS) window.addEventListener(type, revive);
    document.addEventListener("visibilitychange", revive);
    return () => {
      disposed = true;
      es.close();
      for (const type of REVIVE_EVENTS) window.removeEventListener(type, revive);
      document.removeEventListener("visibilitychange", revive);
    };
  }, []);

  return { state, completed, completedVersion };
}
