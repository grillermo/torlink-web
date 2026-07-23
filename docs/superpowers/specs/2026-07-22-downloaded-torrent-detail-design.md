# Downloaded Torrent Detail Page

## Goal

Let a user open a dedicated detail page from any completed torrent in the
Downloads section. The page shows every piece of saved torrent metadata,
including an optional source description and the exact on-disk location of
every downloaded file.

This feature applies to completed entries in download history. Active,
paused, and failed queue items keep their current behavior.

## User Experience

Clicking anywhere on a completed torrent row navigates to
`/downloads/:id`. Existing row action controls remain independent and must not
trigger navigation. The detail page also exposes the completed row's existing
`download again` and `remove` actions.

The page follows the existing terminal-style visual language and presents:

1. A header with the torrent name and current state.
2. A metadata block with every available saved field: source, info hash/ID,
   size, source-time seed count, file count, completion time, and magnet URI.
3. Current seeding status, upload speed, uploaded bytes, and connected peers
   when a live seed record with the same ID exists.
4. A description block containing the full source description, when one was
   supplied by the search source.
5. A paths block ordered as base download folder, torrent root path, then a
   numbered list of every full file path.
6. An action footer containing `download again`, `remove`, and `back`.

Long descriptions, magnets, and paths display without semantic truncation.
They may wrap or scroll within the responsive layout. Browser Back, a visible
Back action, and `Escape` return to `/downloads`.

After `download again`, the app returns to Downloads through the existing
download flow. After a successful `remove`, it returns to Downloads. If the
action fails, the detail remains visible and the existing notice system shows
the failure.

## Routing

Extend the typed route model with an optional completed-download ID. A single
non-overlay segment after `/downloads` is a detail ID; existing reserved
overlay routes such as `/downloads/settings` and `/downloads/help` retain
their current meaning. Route construction URL-encodes the ID, and parsing
decodes it safely.

If no history item matches the route ID, render a dedicated “download not
found” state with a Back action. Do not redirect silently. The normal SPA
fallback already serves the client for this route shape.

The last-route persistence effect records the containing Downloads section,
not the individual torrent detail URL, so relaunching the app cannot strand a
user on a detail for an entry that was later removed.

## Metadata Model and Flow

### Source description

Add an optional `description` field to `TorrentResult`. Source adapters set it
only when their existing response already supplies a useful description; this
feature does not add secondary scraping or network requests. Carry the value
through the download input, `QueueItem`, and `HistoryItem`, then persist it at
completion. Downloads started from a raw magnet or a source without a
description simply omit the field.

The description is untrusted display text. Render it as React text content and
apply the project's existing text-cleaning behavior; never interpret it as
HTML.

### Exact downloaded paths

Extend `TorrentMeta` to expose the complete `torrent.files[].path` list emitted
by WebTorrent. Preserve these resolved relative paths on the queue item while
the torrent downloads, including across queue persistence and restart.

At completion, use Node's platform-aware path utilities to combine the base
folder saved in `QueueItem.dir` with every WebTorrent file path. Normalize and
persist the resulting absolute paths on `HistoryItem.filePaths`. Do not rebuild
paths from the torrent display name because WebTorrent sanitizes names
differently across operating systems.

Persist these three distinct concepts:

- `dir`: the base download folder selected when the torrent began.
- `rootPath`: the common torrent root derived from the captured file paths.
- `filePaths`: every normalized absolute downloaded file path, in WebTorrent's
  metadata order.

For a multi-file torrent whose files share a top-level torrent directory,
`rootPath` is that directory. If the captured paths do not share a torrent
subdirectory, the root is the base folder. For a single-file torrent,
`rootPath` is the single downloaded file's full path. Empty metadata produces
no exact root or file list rather than a guessed value.

The base folder is displayed first and always comes from the folder saved when
the download began, even if the global download-folder setting later changes.

### Backward compatibility

The new description and path fields are optional in persisted types and
loaders. Existing queue and history JSON therefore remains valid without a
migration. For a legacy completed record, show its saved base folder and the
message “Unavailable for downloads completed before path tracking” in place of
the exact root and file list. A missing description displays “No description
available.”

## Components and Responsibilities

- `TorrentEngine` extracts WebTorrent's resolved file paths and reports them
  with the existing metadata callback.
- `DownloadQueue` carries optional description and captured paths through the
  torrent lifecycle, derives absolute/root paths at completion, and persists
  them in history.
- Routing helpers parse and construct the downloaded-detail URL without
  embedding navigation rules in UI components.
- `Downloads` navigates when a completed row is clicked while leaving active,
  paused, and failed row behavior unchanged.
- A focused downloaded-detail component finds the history entry, merges a
  matching live seed record for current statistics, renders metadata and path
  sections, and invokes existing store actions.
- `App` chooses between the Downloads list and downloaded-detail component
  from typed route state and coordinates successful action navigation.

Each unit receives typed data and callbacks; the detail component does not
fetch, parse torrent files, or reach into the engine.

## Error and Edge Cases

- Unknown or stale IDs render the not-found state.
- Legacy records render all available metadata and explicit unavailable states
  for fields that could not have been captured.
- A source description is optional and is displayed as plain text.
- Empty WebTorrent file metadata is persisted as unavailable, never guessed.
- File paths use the host platform's path rules and retain WebTorrent's file
  ordering.
- Duplicate history/seed IDs use history as the durable metadata source and
  the seed record only for current seeding statistics.
- Action failures preserve the detail page and report through the existing
  notice mechanism.

## Testing and Verification

Add focused tests for:

- source descriptions propagating from a result through queue completion and
  history persistence;
- metadata callbacks capturing all WebTorrent file paths;
- base folder, multi-file root, single-file root, and absolute file-path
  derivation on POSIX and Windows-style inputs where supported by the helper;
- old queue/history JSON loading without the new optional fields;
- route parsing, reserved overlays, ID encoding, invalid IDs, and path
  construction;
- completed-row click navigation while adjacent action clicks do not navigate;
- full metadata, description, base folder, root, and every file path rendering;
- legacy unavailable states and not-found routes;
- merging current seed statistics;
- Back control, browser history behavior, and `Escape` navigation;
- successful and failed `download again` and `remove` flows;
- long descriptions and paths remaining accessible in the responsive layout.

Before completion, run the full unit test suite, TypeScript typecheck, and
production build.

## Out of Scope

- A detail page for active, paused, or failed downloads.
- Opening the containing folder or copying paths.
- Fetching descriptions with extra source requests.
- Reconstructing exact file paths for legacy history records.
- Editing torrent metadata from the detail page.
