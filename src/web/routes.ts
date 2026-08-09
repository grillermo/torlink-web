import { CATEGORIES, type Section, type View } from "./store";

export const SECTIONS: Section[] = [...CATEGORIES.map((category) => category.key), "downloads", "seeding"];

export const OVERLAYS = ["settings", "folder", "trackers", "throttle-download", "throttle-upload", "help"] as const;
export type Overlay = (typeof OVERLAYS)[number];

export type PromptValue = "folder" | "trackers" | "download" | "upload";

export interface Route {
  view: View;
  section: Section;
  overlay: Overlay | null;
  downloadId: string | null;
  query: string;
  redirect: boolean;
}

export function parseRoute(pathname: string, search: string): Route {
  const query = new URLSearchParams(search).get("q") ?? "";
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return { view: "splash", section: "all", overlay: null, downloadId: null, query, redirect: false };

  const [sectionSegment, detailSegment, ...rest] = segments;
  const section = SECTIONS.find((candidate) => candidate === sectionSegment);
  const overlay = OVERLAYS.find((candidate) => candidate === detailSegment) ?? null;
  if (section === undefined) return { view: "splash", section: "all", overlay: null, downloadId: null, query: "", redirect: true };

  if (detailSegment === undefined) {
    return { view: "browser", section, overlay: null, downloadId: null, query, redirect: false };
  }

  if (overlay !== null && rest.length === 0) {
    return { view: "browser", section, overlay, downloadId: null, query, redirect: false };
  }

  if (section === "downloads" && rest.length === 0) {
    const downloadId = decodeSegment(detailSegment);
    if (downloadId !== null) {
      return { view: "browser", section, overlay: null, downloadId, query, redirect: false };
    }
  }

  return { view: "splash", section: "all", overlay: null, downloadId: null, query: "", redirect: true };
}

function decodeSegment(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function querySuffix(query: string): string {
  return query ? `?q=${encodeURIComponent(query)}` : "";
}

export function sectionPath(section: Section, query: string): string {
  return `/${section}${querySuffix(query)}`;
}

export function overlayPath(section: Section, overlay: Overlay, query: string): string {
  return `/${section}/${overlay}${querySuffix(query)}`;
}

export function downloadDetailPath(id: string): string {
  return `/downloads/${encodeURIComponent(id)}`;
}

export function downloadFilePath(id: string, index: number): string {
  return `/download/${encodeURIComponent(id)}/${encodeURIComponent(String(index))}`;
}

export function downloadFileUrl(baseUrl: string, id: string, index: number): string {
  return `${baseUrl.replace(/\/+$/, "")}${downloadFilePath(id, index)}`;
}

export function overlayToPrompt(overlay: Overlay | null): PromptValue | null {
  if (overlay === "throttle-download") return "download";
  if (overlay === "throttle-upload") return "upload";
  if (overlay === "folder" || overlay === "trackers") return overlay;
  return null;
}

export function promptToOverlay(prompt: PromptValue): Overlay {
  if (prompt === "download") return "throttle-download";
  if (prompt === "upload") return "throttle-upload";
  return prompt;
}
