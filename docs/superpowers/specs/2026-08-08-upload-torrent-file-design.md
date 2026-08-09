# Upload .torrent file

## Goal

Let the user add a torrent from a local `.torrent` file instead of a search result. A button in the Downloads panel header opens the native file picker; the picked file is parsed, confirmed against a download folder, and queued.

## User flow

1. Downloads view, panel header, right-aligned: a small `⬆ .torrent` button.
2. Clicking it opens the native file selector (hidden `<input type="file" accept=".torrent">`), single file only.
3. The file is uploaded and parsed by the server.
4. The existing download-target confirmation prompt (`FolderPrompt`) appears, exactly as it does for a search result.
5. Confirming starts the download and switches focus to the downloads list.

Duplicate: if the torrent is already known, no prompt appears — a notice reads `Already downloading: <name>` (queued), `Already seeding: <name>`, or `Already downloaded: <name>` (history).

Invalid file: no prompt — a notice reads `Not a valid .torrent file`.

## Architecture

Two hops, so the existing download path is reused unchanged.

### Hop 1 — parse: `POST /api/torrents`

New endpoint in `src/server/http.ts`. Accepts the raw file bytes as the request body (`content-type: application/x-bittorrent`), not JSON.

- Body read with a 2 MB cap, mirroring the existing `readJson` / `PayloadTooLargeError` pattern. Over cap → `413 { error: "payload too large" }`.
- `parseTorrent(buffer)` from `parse-torrent`. Throws or yields no `infoHash` → `400 { error: "Not a valid .torrent file" }`.
- Duplicate check against `core.queue` using its existing accessors — `queue.has(id)`, `queue.getSeed(id)`, and `queue.getHistory().some(h => h.id === id)`. A match → `200 { ok: true, duplicate: "queue" | "seeding" | "history", name }`. Nothing is written.
- Otherwise `saveTorrentMeta(infoHash, bytes)` (existing helper in `src/download/persist.ts`, writes `torrentsDir/<id>.torrent`), then
  `200 { ok: true, id: infoHash, name, magnet, sizeBytes }` where `magnet = toMagnetURI(parsed)` — it carries the announce list from the file.

This endpoint does not start anything. It parses, stores metadata, and reports.

`parse-torrent` is already a direct dependency (`^11.0.21`); no dependency change is needed.

### Hop 2 — start: existing `POST /api/downloads`

The client takes the hop-1 response and calls the existing store method:

```ts
startDownload({ id, name, magnet, sizeBytes, confirmTarget: true })
```

`source` is left undefined — an uploaded torrent has no search source. From here everything is the existing path: `App.startDownload` sets `pendingDownload` and opens the folder prompt, `confirmDownloadTarget` posts `/api/downloads`, `Core.startDownload` creates the folder and calls `queue.add`.

### Local metadata preference

`DownloadQueue.startEngine` currently always passes `item.magnet` to the engine. It changes to prefer the stored `.torrent` file:

```ts
const source = existsSync(torrentPath(item.id)) ? torrentPath(item.id) : item.magnet;
this.engine.add(item.id, source, item.dir, this.engineHandlers(item.id), this.trackers);
```

`TorrentEngine.add` already documents and supports a `.torrent` path as its `source`. An uploaded torrent therefore starts from local metadata with no swarm metadata round-trip, and any resumed download whose metadata was captured earlier gets the same benefit.

Falling back to the magnet keeps behavior identical when no metadata file exists.

## Components

- `src/web/components/UploadTorrentButton.tsx` — new. Renders the button plus its hidden file input, reads the picked file, posts it, and dispatches to `startDownload` or a notice. Self-contained: its only inputs are the store's `startDownload` and `setNotice`.
- `src/web/components/Panel.tsx` — gains an optional `action?: ReactNode` prop. The panel title is a fixed-width ASCII box rule whose fill is computed from the title length, so a button cannot live in that line without breaking the box. `action` renders instead as a right-aligned row at the top of the panel body — visually the panel header, structurally outside the rule.
- `src/web/components/Downloads.tsx` — passes `<UploadTorrentButton />` as the panel's `action`.
- `src/web/theme.css` — a `.panel-action-row` rule for that row.
- `src/web/api.ts` — an `uploadTorrent(file: File)` helper returning the parsed response, alongside the existing `post`.
- `src/server/http.ts` — the `/api/torrents` route, a `readBinary` reader beside `readJson`, and a torrent-response type.
- `src/download/queue.ts` — `startEngine` source preference.

No change to `Core`, `StartDownloadInput`, `AddInput`, or the persisted `QueueItem` shape.

## Error handling

| Case | Response | UI |
|---|---|---|
| Body over 2 MB | 413 `payload too large` | Notice with that text |
| Unparseable / not a torrent | 400 `Not a valid .torrent file` | Notice with that text |
| Already queued/seeding/in history | 200 `duplicate: "queue" \| "seeding" \| "history"` | Notice `Already downloading/seeding/downloaded: <name>` |
| Network/unknown failure | thrown / non-ok | Notice `Couldn't read that .torrent file.` |
| Valid, new | 200 with id/name/magnet | Folder prompt opens |

No client-side validation beyond the `accept=".torrent"` filter on the input — the server is the single source of truth on what parses.

## Testing

`src/server/http.test.ts`
- Valid torrent bytes → 200 with `id` matching the infoHash and the file's `name`; the `.torrent` lands in `torrentsDir`.
- Garbage bytes → 400 `Not a valid .torrent file`.
- Over-cap body → 413.
- Torrent whose id is already in the queue → 200 `duplicate: true`, and no file written.

`src/download/queue.test.ts`
- `add` uses the stored `.torrent` path as the engine source when that file exists.
- Falls back to the magnet when it does not.

`src/web/components/Downloads.test.tsx`
- Button renders in the panel header and clicking it opens the file input.
- A parsed response calls `startDownload` with `confirmTarget: true` and no `source`.
- A duplicate response sets the notice and does not call `startDownload`.
- An invalid response sets the error notice and does not call `startDownload`.

## Out of scope

Multi-file selection, drag-and-drop, a magnet-paste box, and upload progress UI. A `.torrent` file is kilobytes; the round-trip is not worth a progress affordance.
