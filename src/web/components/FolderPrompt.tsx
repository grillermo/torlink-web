import { useEffect, useRef, useState } from "react";
import { ICON } from "../theme";

interface FolderPromptProps {
  width: number;
  dirs: string[];
  active: string;
  mode?: "settings" | "download-confirm";
  onActivate: (dir: string) => void;
  onAdd: (raw: string) => void;
  onRemove: (dir: string) => void;
  onCancel: () => void;
  onConfirm?: (dir: string) => void;
}

export function FolderPrompt({
  width,
  dirs,
  active,
  mode = "settings",
  onActivate,
  onAdd,
  onRemove,
  onCancel,
  onConfirm,
}: FolderPromptProps) {
  const confirming = mode === "download-confirm";
  const [extraDir, setExtraDir] = useState<string | null>(null);
  const displayDirs = extraDir && !dirs.includes(extraDir) ? [...dirs, extraDir] : dirs;
  const addRow = displayDirs.length;
  const [cursor, setCursor] = useState(() => Math.max(0, dirs.indexOf(active)));
  const [selected, setSelected] = useState(active);
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCursor((current) => Math.min(current, displayDirs.length));
  }, [displayDirs.length]);

  useEffect(() => {
    setExtraDir(null);
    setSelected(active);
    setCursor(Math.max(0, dirs.indexOf(active)));
  }, [active, mode]);

  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  const choose = (index: number): void => {
    setCursor(index);
    const dir = displayDirs[index];
    if (confirming && dir) setSelected(dir);
  };

  const submitAddedFolder = (raw: string): void => {
    setAdding(false);
    setValue("");
    if (!confirming) {
      onAdd(raw);
      return;
    }
    const next = raw.trim();
    if (!next) return;
    const existing = dirs.indexOf(next);
    setExtraDir(existing >= 0 ? null : next);
    setSelected(next);
    setCursor(existing >= 0 ? existing : dirs.length);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const tagName = (event.target as { tagName?: string } | null)?.tagName?.toLowerCase();
      if (tagName === "input" || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      } else if (event.key === "ArrowUp" || event.key === "k") {
        event.preventDefault();
        choose(Math.max(0, cursor - 1));
      } else if (event.key === "ArrowDown" || event.key === "j") {
        event.preventDefault();
        choose(Math.min(addRow, cursor + 1));
      } else if (event.key === "a") {
        event.preventDefault();
        setCursor(addRow);
        setValue("");
        setAdding(true);
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (cursor === addRow) {
          setValue("");
          setAdding(true);
        }
        else if (displayDirs[cursor]) {
          if (confirming) onConfirm?.(displayDirs[cursor]);
          else onActivate(displayDirs[cursor]);
        }
      } else if ((event.key === "Delete" || event.key === "d") && cursor < addRow && displayDirs[cursor]) {
        event.preventDefault();
        if (!confirming) onRemove(displayDirs[cursor]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [addRow, confirming, cursor, displayDirs, onActivate, onCancel, onConfirm, onRemove]);

  return (
    <section className="col prompt-modal" role="dialog" aria-label="download folder" style={{ width: `min(${width}ch, 100%)` }}>
      <strong className="accent">download folder</strong>
      <div className="col prompt-body">
        {displayDirs.map((dir, index) => (
          <div className={`folder-row ${index === cursor && !adding ? "accent" : ""}`} key={dir}>
            <button
              aria-pressed={confirming ? dir === selected : undefined}
              className="folder-select"
              onClick={() => {
                if (confirming) choose(index);
                else onActivate(dir);
              }}
              type="button"
            >
              <span className="trunc">{index === cursor && !adding ? `${ICON.pointer} ` : "  "}{dir}</span>{dir === (confirming ? selected : active) ? <span className="good"> {ICON.done}</span> : null}
            </button>
            {confirming ? null : <button aria-label={`Remove ${dir}`} className="folder-remove" onClick={() => onRemove(dir)} type="button">✕</button>}
          </div>
        ))}
        <div className={`folder-row ${cursor === addRow && !adding ? "accent" : ""}`}>
          {adding ? <>
            <span aria-hidden="true">{`${ICON.pointer} `}</span>
            <input
              aria-label="Add download folder"
              className="prompt-input"
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  submitAddedFolder(value);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  if (confirming) onCancel();
                  else {
                    setAdding(false);
                    setValue("");
                  }
                }
              }}
              placeholder="~/Downloads/torlink"
              ref={inputRef}
              value={value}
            />
          </> : <button className="folder-select" onClick={() => { setCursor(addRow); setValue(""); setAdding(true); }} type="button">
            {cursor === addRow ? `${ICON.pointer} ` : "  "}<span className="dim">+ add new folder…</span>
          </button>}
        </div>
      </div>
      <p className="dim prompt-hints kb-only">
        {confirming ? <>↵ confirm   {ICON.dot}   a add   {ICON.dot}   esc cancel</> : <>↵ use   {ICON.dot}   a add   {ICON.dot}   d remove   {ICON.dot}   esc cancel</>}
      </p>
      <div className="prompt-actions">
        {adding ? <button className="ghost-button" onClick={() => submitAddedFolder(value)} type="button">add</button> : null}
        {confirming && !adding ? <button className="ghost-button" onClick={() => onConfirm?.(selected)} type="button">confirm</button> : null}
        <button
          className="ghost-button"
          onClick={adding
            ? () => {
                if (confirming) onCancel();
                else {
                  setAdding(false);
                  setValue("");
                }
              }
            : onCancel}
          type="button"
        >
          {adding || confirming ? "cancel" : "close"}
        </button>
      </div>
    </section>
  );
}
