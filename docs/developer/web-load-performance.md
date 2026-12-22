# Web access load performance

How long it takes from opening Jean web access (the home-screen PWA on a
phone) to being able to send a chat, how to measure it, and what keeps it
fast. Background: issue #75 ("each time I open Jean it says reconnecting and
takes a few seconds").

## Measure it

`scripts/measure-pwa-load.mjs` drives a real browser through the phone flow
and prints medians:

| Scenario | What it times                                                                                                                                                                                                                                                                                                              |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cold`   | empty cache: open URL → shell → tap project → rows → tap row → composer                                                                                                                                                                                                                                                    |
| `warm`   | reload with a warm cache (a PWA relaunch); notes whether the last chat reopened by itself                                                                                                                                                                                                                                  |
| `resume` | composer open, the WebSocket drops (iOS does this whenever the PWA goes to the background), the server is unreachable for `--drop-ms`, then: time until the composer is usable again (`backToUsableMs`), until the "Reconnecting…" pill is gone (`backToPillGoneMs`), blocking overlay time, and whether the page reloaded |

"Usable" means the composer (`[data-chat-input]`) is visible, no full-screen
loading screen is up, and a WebSocket is open.

Chromium runs with phone emulation, CDP network throttling (`--rtt`,
`--down-kbps`) and CPU throttling (`--cpu`). CDP latency does not apply to
WebSocket frames, so the harness proxies the socket and adds `rtt/2` in each
direction. The defaults (180 ms RTT, 20 Mbit/s, 2× CPU) model a phone in
Australia reaching the dante server over Tailscale.

Run it against a sandbox server, never the live one: tapping a row opens a
session and marks it read. Sandbox recipe (copy the data, then start
`jean-server` with its own `HOME`, `JEAN_DATA_DIR`, a free port and
`JEAN_RESOURCE_DIR` pointing at the build to test):

```bash
SB=/tmp/jean-perf; mkdir -p $SB/home $SB/data
rsync -a ~/.local/share/jean/{preferences.json,projects.json,ui-state.json,ui-clients,sessions} $SB/data/
env -i HOME=$SB/home PATH=/usr/bin:/bin JEAN_HEADLESS=1 JEAN_HOST=127.0.0.1 \
  JEAN_PORT=28591 JEAN_NO_TOKEN=1 JEAN_DISABLE_UPDATE_CHECK=1 \
  JEAN_DATA_DIR=$SB/data JEAN_RESOURCE_DIR=<repo with dist/> \
  <jean-server binary> --headless &

node scripts/measure-pwa-load.mjs --url http://127.0.0.1:28591/ \
  --project jean --row "Base Session" --runs 5 --json /tmp/result.json
```

Stop the sandbox by its own PID (and the `codex app-server` it starts); never
`pkill` broadly, the live `jean.service` runs real agent sessions.

## Results (issue #75, 2026-12-11)

Median of 5 runs, 180 ms RTT, 20 Mbit/s, 2× CPU, against a copy of real data.

|                                 | before                                           | after                                       |
| ------------------------------- | ------------------------------------------------ | ------------------------------------------- |
| resume: network back → can send | 2.4 s, then a full page reload (5/5)             | **0.8 s**, no reload (0/5)                  |
| warm reopen → can send          | 0.8 s **plus two taps** (last chat not restored) | **0.7 s, no taps** (last chat restored 5/5) |
| cold: open → can send           | 3.2 s                                            | 3.1 s                                       |
| eager JS on first load          | 2.07 MB                                          | 1.41 MB                                     |

### Issue #81 (2026-12-16)

Median of 5 runs, 180 ms RTT, `--drop-ms 800`, same sandbox data, the
deployed build against this change:

| resume                   | before  | after       |
| ------------------------ | ------- | ----------- |
| network back → can send  | 1118 ms | **937 ms**  |
| network back → pill gone | 1533 ms | **1127 ms** |

The harness talks plain HTTP to localhost, so it does not count the TCP+TLS
handshake the sign-in probe needs on a phone after a suspend, nor the up to
1.5 s wake check on a frozen socket. Real reopens gain more.

### Unused feature probes (2026-12-21)

Median of 5 runs, deployed build against this change, WebSocket limited to
20 Mbit/s, counted until 15 s after the composer is usable:

| cold open                | before | after                   |
| ------------------------ | ------ | ----------------------- |
| WebSocket data received  | 724 KB | **114 KB**              |
| browser main-thread work | 959 ms | **574 ms**              |
| commands sent            | 114    | **75**                  |
| open → can send          | 3.5 s  | 3.4 s (no clear change) |

While the socket is down, web access keeps the last data on screen under a
small "Reconnecting…" pill (`ReconnectingPill`) that appears only after 1.5 s,
so most resumes show nothing. A view chunk that is still loading shows an
in-area spinner (`ViewLoading` in `MainWindowContent`), not the full-screen
`JeanLoadingScreen`, which is now used only before the first data arrives.

## What keeps it fast

- **Reconnect without a serial chain (#81).** A browser that already signed
  in opens the new socket at once and runs the `/api/auth` probe alongside
  it (`probeAlongsideSocket` in `src/lib/transport.ts`). A refused cookie or
  a new web build still closes that socket. A socket attempt that never
  opened does not reject commands queued during the gap. On wake, a socket
  that got no frame while the page was hidden for longer than one heartbeat
  is treated as frozen and replaced at once, without the wake check. The
  pill goes as soon as the socket is open; `resyncAfterReconnect` runs
  behind it while the transport holds stream events.
- **No reload on a dropped socket.** The transport reopens the socket in
  memory and `resyncAfterReconnect` (`src/services/reconnect-resync.ts`)
  refreshes run state and queries. Only a restarted or updated server
  (`reloadRequired`) reloads the page. Commands sent while the socket is down
  queue and go out on reconnect.
- **Reopen the last chat.** The open chat is saved to `localStorage` whenever
  the page is hidden (`captureWebReloadState` in `App.tsx`, 12 h TTL in
  `src/lib/web-reload-state.ts`). iOS clears `sessionStorage` when it kills a
  backgrounded PWA, so `sessionStorage` is not enough. Closing the chat clears
  the record. When a restore is pending, the canvas and session modal chunks
  start loading at module evaluation, in parallel with `/api/init`.
- **Probe only active backends.** Each status, auth or model probe starts a CLI
  on the server. `useInstalledBackends` and `useBackendAuthStatuses` skip
  backends that are hidden in Settings → Backends (`active_backends`, see
  `src/lib/active-backends.ts`). Pass `include` with the backend of the open
  session, or sending from it is blocked. Only the settings pane uses `all`.
- **Load data that only a menu shows when that menu opens.** Checkpoint lists
  (up to 1.9 MB), the `@` file list (550 KB), security alerts, and on phones the
  discussion, security, Sentry and saved context lists. CLI update checks run
  only in the desktop app.
- **Keep rarely used surfaces out of the boot path.** The command palette (and
  the settings search it pulls in), the agents page, the session modal and
  terminal are lazy. See "Lazy views and modals" and "Icon chunk" in
  `performance-patterns.md`. Do not start large chunks before `/api/init`
  resolves on a cold start: that measured 2 s slower to the shell.

## Which features are used

The server counts the commands that web clients invoke over the WebSocket,
per local day, in `<data dir>/command-usage.json` (only names and counts,
never arguments; internal agent and MCP calls are not counted). Use it to
decide what else can load lazily:

```bash
jq '.days | to_entries | last' ~/.local/share/jean/command-usage.json
jq '[.days[] | to_entries[]] | group_by(.key)
    | map({command: .[0].key, count: (map(.value) | add)})
    | sort_by(-.count)' ~/.local/share/jean/command-usage.json
```

The file is written at most once a minute, so the last minute of counts can
be lost when the server stops.
