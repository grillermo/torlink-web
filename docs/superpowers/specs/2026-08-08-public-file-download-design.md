# Public File Downloads

## Goal

Let a user download files from a completed torrent to the device running the
browser. Links use the configured public host from `.env` and serve each
recorded file individually.

## Configuration

Add this repository-level environment setting:

```env
HOST=torlink.chiq.me
```

Load `.env` with Node's built-in `process.loadEnvFile()`. The application uses
`HOST` for generated download URLs and falls back to `localhost` when it is not
configured. A host without a scheme uses HTTPS; an explicitly supplied scheme
is preserved.

The HTTP server remains bound as it is today. DNS, a reverse proxy, or a
tunnel must route `torlink.chiq.me` to the running server.

## HTTP endpoint

Add a public GET endpoint:

```text
/download/:torrentId/:fileIndex
```

The handler decodes the torrent ID, parses the non-negative file index, finds
the matching history record, and selects only its persisted `filePaths` entry.
It rejects malformed IDs, invalid indexes, missing history records, legacy
records without tracked paths, missing files, and directories with 404.

The endpoint never accepts a filesystem path from the request. It streams the
selected recorded file with its size, an inferred content type, and an
attachment `Content-Disposition` filename derived from the file basename.

## State and URL flow

Expose the configured public host in the server's live app state so the browser
does not need build-time environment injection. The field is optional for
backward-compatible test fixtures and client state, with `localhost` as the
client fallback.

The UI constructs an absolute HTTPS URL from that host and the endpoint path.
Torrent IDs and file indexes are URL-encoded by the existing route helpers or a
small download-link helper.

## User experience

On the completed torrent detail page:

- a single-file torrent gets one `download to this device` link;
- a multi-file torrent gets one `download to this device` link beside each
  tracked file path;
- legacy records and records with no tracked files show no download link.

Links are normal anchors so the browser performs the download without client
side fetch buffering or custom archive generation.

## Error handling and security

- Only files already recorded in completed history are addressable.
- The handler verifies the selected path is a regular file before streaming.
- Request IDs and indexes are validated before filesystem access.
- No ZIP files, temporary archives, filesystem browsing, or extra persistence
  are added.
- The configured hostname does not make the service internet-accessible by
  itself; deployment must provide the corresponding DNS/proxy/tunnel route.

## Testing

Add focused tests for:

- `.env` host loading and URL construction;
- valid single-file and multi-file download responses;
- attachment headers and file contents;
- unknown IDs, invalid indexes, legacy records, missing files, and directories;
- download links rendered for single-file and multi-file detail views and
  omitted when paths are unavailable.

Run the focused tests, the full test suite, typecheck, and production build.

## Out of scope

- ZIP or other archive generation.
- Authentication, expiring links, or access control changes.
- Changing the server bind address.
- Opening folders or downloading the `.torrent` metadata file itself.
