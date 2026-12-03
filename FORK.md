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
- **mp4 conversion for Infuse**: finished videos are remuxed by ffmpeg into an mp4 with AAC audio
  (English/Spanish tracks only), the original deleted, at the lowest CPU priority, with a
  `converting` state that counts as busy. Lives in `src/download/convert.ts`, `src/download/queue.ts`.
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
5. **Check the import did not quietly break a feature.** For each item in
   [What the fork adds](#what-the-fork-adds-and-must-keep), confirm it survived.
6. **Pass the definition of done**: `npm run typecheck`, `npm test`, `npm run build`, and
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

## Upstream commits left out

Every upstream commit the fork reviewed and decided not to take, and why. A sync reads this first.
To take a commit later, import it and move its row to the Imported table.
Revisit an entry when the conflict may be gone.

| Upstream | Date | Upstream subject | Conflicts with | Why it is left out | Decided |
|---|---|---|---|---|---|

## Issue reviews

Upstream ranges already searched for a fix to a specific problem. Before searching again for the
same problem, only look at upstream commits newer than the recorded boundary:

```bash
git log --reverse --no-merges --format='%h %ad %an %s' --date=short --abbrev=8 <LAST_REVIEWED_SHA>..upstream/main
```

None recorded yet.
