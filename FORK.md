# Fork

This repository (`github`, [grillermo/torlink-web](https://github.com/grillermo/torlink-web))
is a fork of [baairon/torlink](https://github.com/baairon/torlink) (`upstream`). This file
records how the fork brings in upstream commits without losing its own features, and where the
last sync stopped.

- Remote `upstream` is upstream (`https://github.com/baairon/torlink`).
- Remote `github` is the fork (`git@github.com:grillermo/torlink-web.git`).
- The fork's branch is `main`; upstream's is `main`.
- Fork point: `f3880f15` (2026-07-01, "feat: let users add their own trackers via the t key (#31)").

**Pointed at this file with no other task, sync the fork: follow [Syncing](#syncing) end to end.**

## Current import goal

The current goal of imports is to keep torlink's engine and search sources healthy under the
fork's web UI. Prioritize upstream commits that:

- fix downloading, seeding, resuming or crashes in the engine (`src/download`),
- fix or add search sources, or fix how results are parsed, sorted and merged (`src/sources`),
- fix dependency or build problems (node-datachannel, WebRTC, uTP, pinned packages).

Commits outside the goal are not imported yet, and are not listed as left out unless they were
reviewed and rejected. Upstream features built as Ink TUI keypresses only come in when the fork
wants the feature, ported to the web UI.

## What the fork adds, and must keep

Every fork feature a sync must protect, with where it lives (files, settings keys, routes, tests)
so a sync can confirm it survived. When an upstream commit would break one, keep the fork's behavior
and adapt the upstream change around it.

- **Local web app**: an HTTP server with SSE state and search streams, and a React SPA built with
  Vite, replacing the Ink TUI. Lives in `src/server/` (`core.ts`, `http.ts`, `sse.ts`,
  `state.ts`, `search.ts`), `src/web/`, `src/cli/`, `vite.config.ts`, `tsup.config.ts`.
  Every action is reachable by touch and mobile friendly; keyboard hotkeys still work.
- **URL routing**: view, section, query and overlays live in the URL; the server serves
  `index.html` for extensionless client routes, and `/` redirects to the last visited route.
  Lives in `src/web/` (route mapping, router), `/api/last-route`, config key `lastRoute`.
- **Multiple download folders**: a remembered list with a picker. Config key `downloadDirs` in
  `src/config/config.ts`.
- **.torrent upload**: `POST /api/torrents` and an upload button in the downloads panel (with
  the iOS picker fix). Lives in `src/server/torrent-upload.ts`, `src/server/http.ts`,
  `src/web/components/`. Downloads start from cached .torrent metadata when present.
- **Completed downloads detail pages and file serving**: completed torrents have detail pages,
  history persists source descriptions and exact file paths, and the server serves completed files
  with device download links under a public base URL (`publicBaseUrl` in `src/server/state.ts`).
- **mp4 conversion for Infuse and TV browsers**: finished videos are converted by ffmpeg into an mp4
  with 8-bit H.264 video up to 1080p (HEVC, AV1, 10-bit, 4K re-encoded on VideoToolbox, HDR
  tone-mapped) and AAC audio (English/Spanish tracks only), text subtitles, chapters and tags kept,
  each output checked against its original before the original is deleted, at the lowest CPU
  priority, with a `converting` state that counts as busy. `scripts/convert-library.ts` runs the
  same conversion over an existing library (every language kept). Lives in
  `src/download/convert.ts`, `src/download/queue.ts`, `scripts/convert-library.ts`.
- **Wake wrapper**: a Go proxy (`torlink-wake`) on port 5173 starts the Node server on 5174
  on demand and puts it to sleep when idle with nothing downloading or converting. Lives in
  `wake/`, `serve`, the busy endpoint in `src/server/http.ts`, env `TORLINK_PORT`,
  `TORLINK_NODE_PORT`.
- **Tooling**: `./serve` (production build and tmux start, run by git-sync and at boot; the app is
  a production service behind `~/c/server/Caddyfile`), `.worktrees/` and `.torlink-token` in
  `.gitignore`, `docs/superpowers/` specs and plans.

When the fork gains a feature, add it here in the same commit, so the next sync knows to protect it.

## What the fork does not carry

- **The Ink TUI** (`ae19043d`). The terminal UI is gone; torlink is a web app. Upstream changes to
  TUI components, keybindings, the footer, the `?` cheatsheet and text fields are skipped, or the
  feature is ported to `src/web/` without that part. Do not reintroduce Ink.
- **Token authentication** (`b83dd291`). The server runs without a token gate. Upstream changes to
  token handling are skipped.
- **In-app quitting** (`73357514`). There is no quit action; the wake wrapper manages the
  process. Upstream changes to quit flows are ported without that part.
- **Shutdown when downloads are done** (`ef6fa89a` reverted `a7c2da39`). Sleeping is the wake
  wrapper's job.
- **ASCII wordmark logo** (`6b29522c`). Upstream logo fixes are skipped.

## Syncing

Only commits that serve the [current import goal](#current-import-goal) come in, cherry-picked so
every fork commit names its upstream source.

1. **Start clean.** `git status` must be clean on `main`. Run
   `git fetch --multiple upstream github`, and make sure `main` is not behind `github/main`.
2. **Survey.** List upstream commits that are neither imported nor left out yet (oldest first). It
   filters out every upstream hash in the tables below, because adapted cherry-picks no longer match
   their upstream patch and `git cherry` cannot detect them:

   ```bash
   git log --reverse --no-merges --format='%h %ad %an %s' --date=short --abbrev=8 main..upstream/main | grep -vFf <(grep -oE '^\| `[0-9a-f]{8}`' FORK.md | grep -oE '[0-9a-f]{8}')
   ```

   Pick the commits that serve the goal. Read the diff of any whose subject is ambiguous. Pull in
   earlier commits they depend on.
3. **Cherry-pick in upstream order**:

   ```bash
   git cherry-pick -x <upstream-sha>
   ```

4. **Adapt toward the fork.** Where a commit touches something in
   [What the fork does not carry](#what-the-fork-does-not-carry), drop or port that part. Where it
   would break a feature in [What the fork adds](#what-the-fork-adds-and-must-keep), keep the fork's
   behavior and adapt the upstream change around it. Split a large commit into several fork commits
   when that keeps each one coherent.
   The fork installs with pnpm: drop any `package-lock.json` change and run `pnpm install` to update
   `pnpm-lock.yaml`.
5. **Check the import did not quietly break a feature.** For each item in
   [What the fork adds](#what-the-fork-adds-and-must-keep), confirm it survived.
6. **Pass the definition of done**: `pnpm run typecheck`, `pnpm test`, `pnpm run build`, and
   `go test ./...` in `wake/` if it changed. Upstream tests that assume something the fork changed
   get adjusted in a follow-up commit that names the upstream commit.
7. **Record it.** Add a row per upstream commit to
   [Imported upstream commits](#imported-upstream-commits), in upstream order, and a row per
   rejected commit to [Upstream commits left out](#upstream-commits-left-out).
8. **Report and stop**: what came in, what was adapted or split and why, what was left out, and the
   test and build results. Ask before pushing to `github` and before running `./serve` or
   deploying anything (main is git-synced to the macmini, where `./serve` runs on new code).

## Imported upstream commits

| Upstream | Date | Upstream subject | Fork commit | Notes |
|---|---|---|---|---|
| `dd5f1bc5` | 2026-07-02 | feat: paginate the fitgirl feed three pages deep for fuller browse and search | `28246c55` | |
| `66913d34` | 2026-07-09 | feat: add BitTorrented as a search source (#78) | `35b6a595` | |
| `afe61920` | 2026-07-10 | fix: optimize 1337x scraper loading speed (#70) | `ab22751d` | |
| `dbe543b4` | 2026-07-02 | fix: drop SolidTorrents so games stop showing under TV (#33) | `4ff8eeb` | TUI parts dropped; web source tags, `.source-solid` and tests updated |
| `75af6430` | 2026-07-05 | fix: disable NAT-PMP on macOS to prevent EADDRINUSE crash on port 5350 (#45) | `fe25292` | NAT-PMP option merged with the fork's bandwidth limits; tests in `engine.options.test.ts` |
| `8673f744` | 2026-07-05 | feat: sort search results by date added (#48) | `8845d1f` | Plus `0c0b8cb`: the Added header toggles the new sort, for touch |
| `661f90f7` | 2026-07-07 | feat: make search streaming fluid and the ? cheatsheet responsive | `9f6248c` | Partial: only the abortable backoff sleep in `src/util/net.ts` |
| `f638f041` | 2026-07-10 | fix: rebuild node-datachannel from source when prebuild fails on Node 22+ (#64) | `b7f56a7` | No preview files; `files` keeps `dist` plus the script |
| `c6d84bd0` | 2026-07-09 | fix: add HTTP tracker endpoints and name the exact WebRTC build packages | `b5a2ca9` |  |
| `31020f37` | 2026-07-12 | fix: safely handle webtorrent getter errors during metadata parsing (#86) | `60ccc89` |  |
| `d0370c3c` | 2026-07-13 | fix: run without WebRTC peers when the native module is missing (#89) | `7136af4` | Covers the `torlnk` bin only; `./serve` runs `dist/index.js` |
| `73a50933` | 2026-07-22 | fix(boot): keep startup resilient when saved state fails to restore (#111) | `77ca357` | Queue keeps cached-metadata starts and has no download cap; boot guard ported to `Core.boot` |
| `52934086` | 2026-07-22 | fix(boot): pin uint8-util 2.2.6 and self-heal boot after engine crashes | `7892627` | Crash-boot breaker and rejection containment wired into `Core.boot` and `src/index.ts`; safe mode also pauses `converting` items |
| `1aac0bf6` | 2026-07-22 | refactor(boot): drop guards that cannot fire and document the ones that can | `202510d` | Partial: `src/download` only |
| `de43d0f0` | 2026-07-31 | fix(engine): ensure stats safely handles getter errors and invalid timeRemaining values (#126) | `897a141` |  |
| `ace41fb9` | 2026-08-13 | fix: keep a torrent's own trackers in the magnet built from its file (#146) | `963866a` |  |
| `d5e75cbc` | 2026-08-15 | fix: retry apibay search when it answers with its no-results sentinel (#155) | `9d78e8e` |  |
| `9d892658` | 2026-08-28 | fix: take node-datachannel's prebuilt binaries instead of its install script (#173) | `0e1a3bc` | Lockfile regenerated from the fork's own |
| `0cb8ca23` | 2026-08-28 | fix: keep an unreadable feed date out of the sort comparator (#174) | `9fca1c3` | stripControl tests from the skipped 87880d25 left out |
| `476782e4` | 2026-08-28 | fix: make EZTV answer a search instead of returning nothing (#177) | `4b06379` |  |
| `f178b42a` | 2026-08-28 | fix: stop the search cache growing without a ceiling (#179) | `f5451b4` |  |
| `2ede3e4e` | 2026-08-28 | fix: merge duplicate rows instead of dropping the losers' trackers (#175) | `773c448` | Dedupe moved to `src/web/dedupe.ts`; bare-infohash `parseInput` (bf2daceb) not taken at the time, later imported, see its own row |
| `833dadb0` | 2026-08-28 | feat: add TORLINK_NO_WEBRTC to turn the WebRTC stack off per machine (#178) | `5981f0b` |  |
| `f187dd65` | 2026-08-29 | fix(sources): normalize base32 infohashes in 1337x scraper (#181) | `b8e50f7` | Superseded by c9f0ab0e |
| `918d3f6c` | 2026-08-29 | fix: seed shutdown, the serve body cap, and trackers on resume | `9a12543` | Partial: only trackers on resume (`trackersOf` passed as announce) |
| `353c3328` | 2026-09-06 | fix(download): disable uTP to prevent ENOBUFS socket exhaustion crashes (#185) | `8fe97ff` | Superseded by cd230f1d |
| `cd230f1d` | 2026-09-06 | fix(download): restore uTP by default, add TORLINK_NO_UTP opt-out | `796dff1` | Merged with the fork's bandwidth limits |
| `467c0e4c` | 2026-09-27 | fix(download): start a restored seed's grace after its piece check | `e3ff15b` | Only the ready-handler test added to the fork's `engine.test.ts` |
| `21038718` | 2026-10-07 | fix(search): cap Retry-After waits, add a headless --timeout | `e58d1d1` | Partial: only the Retry-After cap; BitTorrented now answers 503 with Retry-After: 86400 |
| `1d5bf929` | 2026-10-09 | fix(search): sort FitGirl search feed by relevance (#198) | `7a786b7` |  |
| `2992acb1` | 2026-11-04 | fix(download): take webtorrent 3 so uTP peers share one UDP socket (#205) (#208) | `52da895` | Drops the uint8-util pin; lockfile regenerated from the fork's own |
| `c9f0ab0e` | 2026-11-04 | fix(search): drop 1337x, now behind a browser challenge on every mirror (#211) | `14ef5b1` | Web source tags and `.source-1337x` lose their 1337x cases |
| `394b0b66` | 2026-11-06 | fix: pin plaintext peers and harden the bound daemon, bump to 1.11.0 | `4eec87c` | Partial: only the `secure: 0` plaintext-peer pin |
| `ae64054a` | 2026-11-08 | fix: release discarded HTTP response bodies (#212) | `106553e` | Plus `0d9d419`: typed the test table for the fork's typecheck |
| `bf2daceb` | 2026-07-02 | feat: accept a bare infohash (#32) | `c3aa887` | TUI parts dropped; wired into `src/index.ts`'s CLI launch and `src/web/App.tsx`'s search-bar submit instead |
| `ac69f7d6` | 2026-12-04 | perf: seeds with unchanged files skip the check; the rest check in turn | `8849190` | Rebuilt on the fork's own simpler `engine.ts` (no Registration/attach/rebuild from upstream's network-binding feature, which the fork doesn't carry); verified file times live on `HistoryItem.fileTimes` |
| `0783279a` | 2026-12-23 | fix(rss): normalize the info hash and never store a NaN date (#245) | `5d0d1b7` |  |
| `6826f82a` | 2026-12-23 | fix(ui): strip C1 controls in cleanText (#243) | `cc73482` | `stripControl()` not taken (see `87880d25` below); only the shared `cleanText()` hardening |

## Upstream commits left out

Every upstream commit the fork reviewed and decided not to take, and why. A sync reads this first.
To take a commit later, import it and move its row to the Imported table.
Revisit an entry when the conflict may be gone.

| Upstream | Date | Upstream subject | Conflicts with | Why it is left out | Decided |
|---|---|---|---|---|---|
| `6e4c36ed` | 2026-07-09 | fix: coalesce streaming search updates so input bursts aren't dropped (#80) | Ink TUI | Throttles Ink re-renders so they don't block stdin; the web search hook has no such input path | 2026-12-03 |
| `87880d25` | 2026-07-05 | fix(ui): sanitize terminal escape sequences in result detail view (#44) | Ink TUI | Adds `stripControl()` for the Ink detail pane's raw magnet/infoHash display. The fork has no terminal to protect (React escapes text) and no raw terminal writes of those fields exist. Already skipped when `0cb8ca23` was imported ("stripControl tests from the skipped 87880d25 left out"); recorded here | 2026-12-26 |
| `618c78dd` | 2026-07-17 | feat(queue): cap concurrent downloads via TORLINK_MAX_DOWNLOADS (#102) | — | User declined: no concurrency cap wanted | 2026-12-26 |
| `215bf931` | 2026-07-17 | fix(queue): promote persisted queued items without a cap and render queued rows distinctly | `618c78dd` | Fixes a bug in the download-cap feature (`618c78dd`), declined alongside it | 2026-12-26 |
| `cbe07d6e` | 2026-11-04 | feat: bind peer traffic to one interface, with fixed ports and a /network API (#210) | headless daemon (`/network` API) | User declined: niche (multi-NIC binding), and its API lives in upstream's own headless daemon, which the fork doesn't carry | 2026-12-26 |
| `0eef299d` | 2026-09-14 | feat: generate playlists for torrent media folders (#192) | headless daemon, Ink `App.tsx` | User declined | 2026-12-26 |
| `ab9570a8` | 2026-12-04 | feat: search your own indexers from the config file | — | User declined: custom/self-hosted RSS/Atom indexers not wanted right now; this was the biggest item offered | 2026-12-26 |
| `d8723f82` | 2026-12-04 | fix: private torrents keep to their trackers; a failed indexer says why | `ab9570a8` | Fixes and hardens the custom-indexers feature (`ab9570a8`), declined alongside it | 2026-12-26 |
| `a7017555` | 2026-07-31 | feat: export a search result as .torrent without downloading it (#125) | — | User declined | 2026-12-26 |
| `c63187ec` | 2026-07-06 | feat: export torrent files (#62) | `a7017555` | Earlier export-to-.torrent feature; declined alongside `a7017555` | 2026-12-26 |
| `fa770d2c` | 2026-10-15 | feat: select multiple results with space and download them together (#200) | — | User declined: needs a real web multi-select UI the fork doesn't have | 2026-12-26 |
| `7b297462` | 2026-08-05 | Highlight Selected Items (#130) | `fa770d2c` | Highlighting for the multi-select feature (`fa770d2c`), declined alongside it | 2026-12-26 |
| `e6540665` | 2026-07-17 | feat: add in-memory multi-token filter for search results (#99) | — | User declined: the fork's own `FilterChips.tsx` is category-only; this would need a new filter input | 2026-12-26 |
| `87a46a11` | 2026-07-17 | fix: filter bar row placement, closure-safe filter commits, and filter UI render tests | `e6540665` | Fixes bugs in the multi-token filter (`e6540665`), declined alongside it | 2026-12-26 |
| `fbd5d4c0` | 2026-12-19 | feat: announce as torlink; smoother snow, bump to 1.13.0 | — | User declined the engine-only "announce as torlink/\<version\>" part on offer; the rest of the commit is Ink splash-snow styling, not applicable | 2026-12-26 |

## Issue reviews

Upstream ranges already searched for a fix to a specific problem. Before searching again for the
same problem, only look at upstream commits newer than the recorded boundary:

```bash
git log --reverse --no-merges --format='%h %ad %an %s' --date=short --abbrev=8 <LAST_REVIEWED_SHA>..upstream/main
```

None recorded yet.
