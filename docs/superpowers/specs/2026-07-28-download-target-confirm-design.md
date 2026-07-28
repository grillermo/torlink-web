# Download Target Confirmation

## Goal

Before a normal web-UI download starts, force the user through the existing
download-folder picker. The current default folder is preselected. The download
does not begin until the user confirms the target folder.

Confirming a folder has two effects:

- the chosen folder becomes the default for future downloads;
- the pending download starts in that folder.

## Scope

Included download triggers:

- pressing `d` on a search result;
- clicking a search result download action;
- pressing `d` from a result detail view.

Excluded download triggers:

- CLI/startup downloads continue to use the current default folder immediately;
- "download again" from completed downloads skips the confirmation popup and
  reuses the original completed item's saved folder.

## UX

The app reuses the existing `FolderPrompt` UI instead of adding a native
filesystem browser.

For normal web downloads, `FolderPrompt` opens in a new confirmation mode:

- The active default `config.downloadDir` is selected when the popup opens.
- Moving the cursor only changes the selected folder. It does not activate the
  folder and does not start the download.
- Adding a typed folder selects it for the pending download, but still does not
  start the download until Confirm.
- Confirm starts the pending download and closes the popup.
- Escape/cancel closes the popup and clears the pending download.

The existing settings-folder flow keeps its current immediate behavior:
selecting or adding a folder through Settings/Folder activates it right away.

## State model

`App.tsx` owns a pending download object while the confirmation popup is open.
The pending object contains the same input currently passed to `startDownload`
from search results.

`FolderPrompt` becomes mode-aware:

- `settings` mode keeps the current activate/add/remove behavior;
- `download-confirm` mode tracks a selected folder and exposes Confirm/Cancel.

The selected folder is local UI state until Confirm. This prevents accidental
downloads when the user is only navigating the picker.

## Server/core behavior

The server action that starts a download needs to accept an optional explicit
target folder plus a clear persistence mode:

- no target folder: use the current default folder, preserving CLI/startup
  behavior;
- target folder with `makeDefault: true`: use the target folder and save it as
  the new default;
- target folder with `makeDefault: false`: use the target folder for this
  download only and leave the current default unchanged.

On a confirmed normal web download, the app sends the selected folder with
`makeDefault: true`:

1. Normalize and create the selected folder using the same folder logic as the
   existing folder picker.
2. Save it as `config.downloadDir` and ensure it is present in
   `config.downloadDirs`.
3. Add the download to the queue using that selected folder.

If folder creation fails, the download does not start and the app shows the
same kind of notice used by the existing folder picker.

For CLI/startup downloads, no explicit target is supplied, so the existing
default-folder behavior stays unchanged.

For "download again", the app supplies the original completed item's saved
folder with `makeDefault: false`, without opening the picker.

## Data flow

Normal web result download:

1. Result component calls the app's download-request handler.
2. App stores the pending download and opens `FolderPrompt` in
   `download-confirm` mode.
3. User selects or adds a folder.
4. User confirms.
5. App posts the pending download plus selected folder to `/api/downloads`.
6. Server normalizes/creates/activates the folder and queues the download.
7. SSE state update reflects both the new default folder and the queued
   download.

Download again:

1. Completed item action calls the existing download-start path with the item
   metadata and original saved folder.
2. App posts directly to `/api/downloads` with `makeDefault: false`.
3. Server queues the download in the supplied folder without changing the
   default folder.

## Error handling

- Cancel or Escape: close the popup, clear pending state, no server request.
- Confirm without a pending download: close the popup and show no download side
  effect. This should only be a defensive guard.
- Invalid or uncreatable folder: keep the popup open, show a notice, and do not
  start the download.
- Failed confirmed `/api/downloads` request: keep the popup open with the
  pending download and selected folder intact, show the returned notice, and do
  not start the download.

## Testing

Add or update tests for:

- normal search-result download opens the folder confirmation popup instead of
  posting immediately;
- the default folder is selected when the popup opens;
- selecting another remembered folder and confirming posts the download with
  that folder and activates it;
- adding a new folder in confirmation mode does not start until Confirm;
- Escape/cancel does not post and clears the pending download;
- existing settings-folder picker still activates immediately;
- CLI/startup download behavior remains immediate default-folder behavior;
- "download again" posts directly with the completed item's saved folder and
  does not open the popup or change the default.

## Out of scope

- Native filesystem browsing.
- Per-download folder history beyond the existing remembered folder list.
- Changing the visual style of the picker outside the extra Confirm action.
- Prompting for "download again".
