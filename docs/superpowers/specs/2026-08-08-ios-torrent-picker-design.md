# iOS `.torrent` picker compatibility

## Problem

iOS Files dims `.torrent` files for torlink's upload control because the hidden
file input supplies both the nonstandard `.torrent` extension and the
`application/x-bittorrent` MIME type in its `accept` attribute.

## Design

Remove the `accept` attribute from `UploadTorrentButton` so the native picker
can select the file. The existing `POST /api/torrents` endpoint remains the
validation boundary: it parses the raw bytes and rejects anything that is not
a valid torrent. No client-side validation or new upload plumbing is needed.

Add one component regression test that verifies the file input has no
restrictive `accept` attribute. Existing upload behavior and invalid-file
notices remain unchanged.

## Scope

Only `src/web/components/UploadTorrentButton.tsx` and its test change after
this spec. No server, API, dependency, or UI redesign work is included.
