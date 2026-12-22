#!/usr/bin/env node
/**
 * Measure how long Jean web access takes before the user can send a chat.
 *
 * Drives a real browser through the phone flow and reports wall times:
 *
 *   cold   - empty cache: open URL -> shell -> tap project -> composer
 *   warm   - reopen with a warm HTTP cache (the PWA relaunch case)
 *   resume - composer open, the WebSocket drops (iOS kills it in the
 *            background), then: time until the composer is usable again,
 *            whether a blocking overlay showed, and whether the page reloaded.
 *
 * "Usable" = composer ([data-chat-input]) visible, no full-screen loading
 * overlay ([data-jean-loading-screen] or a role=status "Loading/Reconnecting"
 * text), and a live WebSocket.
 *
 * Usage:
 *   node scripts/measure-pwa-load.mjs --url http://127.0.0.1:28591/ \
 *     --project jean [--row "worktree name"] [--runs 5] [--rtt 180] \
 *     [--down-kbps 20000] [--cpu 2] [--browser chromium|webkit] [--json out.json]
 *
 * Network/CPU throttling uses Chrome DevTools Protocol, so it applies to
 * Chromium only. WebKit runs unthrottled (useful for engine behaviour).
 *
 * Point it at a sandbox server (see docs/developer/web-load-performance.md),
 * not at the live one: tapping a row opens a session and marks it read.
 */
/* global document */
import { chromium, webkit, devices } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const { values: opts } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:28591/' },
    project: { type: 'string', default: 'jean' },
    row: { type: 'string', default: '' },
    runs: { type: 'string', default: '3' },
    rtt: { type: 'string', default: '180' },
    'down-kbps': { type: 'string', default: '20000' },
    'up-kbps': { type: 'string', default: '5000' },
    cpu: { type: 'string', default: '2' },
    browser: { type: 'string', default: 'chromium' },
    scenarios: { type: 'string', default: 'cold,warm,resume' },
    'drop-ms': { type: 'string', default: '1500' },
    json: { type: 'string' },
    label: { type: 'string', default: '' },
  },
})

const RUNS = Number(opts.runs)
const RTT = Number(opts.rtt)
const CPU = Number(opts.cpu)
const DROP_MS = Number(opts['drop-ms'])
const SCENARIOS = new Set(opts.scenarios.split(','))
const TIMEOUT = 60_000

const engine = opts.browser === 'webkit' ? webkit : chromium

/** Overlay text the app shows while it blocks the whole screen. */
const BLOCKING_TEXT = /^(Loading Jean|Reconnecting to Jean|Checking connection)/

async function throttle(page) {
  if (opts.browser !== 'chromium') return
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: RTT,
    downloadThroughput: (Number(opts['down-kbps']) * 1024) / 8,
    uploadThroughput: (Number(opts['up-kbps']) * 1024) / 8,
  })
  if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
}

/**
 * Route the app WebSocket through Playwright so the harness can cut it the
 * way iOS does when the PWA goes to the background.
 */
async function trackSockets(page) {
  const state = { open: 0, live: new Set(), blocked: false }
  await page.routeWebSocket(/\/ws(\?|$)/, ws => {
    if (state.blocked) {
      ws.close({ code: 1006, reason: 'offline' })
      return
    }
    state.open++
    const server = ws.connectToServer()
    bridge(ws, server)
    state.live.add(ws)
    ws.onClose(() => state.live.delete(ws))
    server.onClose(() => state.live.delete(ws))
  })
  return state
}

/**
 * CDP latency emulation does not delay WebSocket frames, so the proxy adds
 * half the RTT in each direction. Equal delays keep frame order.
 */
function bridge(ws, server) {
  const half = RTT / 2
  ws.onMessage(m => setTimeout(() => server.send(m), half))
  server.onMessage(m => setTimeout(() => ws.send(m), half))
}

/** Sample UI state inside the page. */
function probe(page) {
  return page.evaluate(blocking => {
    const re = new RegExp(blocking)
    const overlay =
      !!document.querySelector('[data-jean-loading-screen]') ||
      [...document.querySelectorAll('[role=status]')].some(e =>
        re.test((e.textContent || '').trim())
      )
    const input = document.querySelector('[data-chat-input]')
    const visible = !!input && input.getClientRects().length > 0
    const pill = !!document.querySelector('[data-reconnecting-pill]')
    const root = document.getElementById('root')
    const mounted = !!root && root.children.length > 0
    const rows = !!document.querySelector('[data-canvas-worktree-row]')
    const modal = !!document.querySelector(
      '[data-testid="session-chat-modal-swipe"]'
    )
    return { overlay, composer: visible, pill, mounted, rows, modal }
  }, BLOCKING_TEXT.source)
}

async function waitFor(page, predicate, label, sockets) {
  const start = Date.now()
  for (;;) {
    let s
    try {
      s = await probe(page)
    } catch {
      s = null // navigation in progress
    }
    if (s && predicate(s, sockets)) return Date.now() - start
    if (Date.now() - start > TIMEOUT) throw new Error(`timeout: ${label}`)
    await page.waitForTimeout(20)
  }
}

const shellReady = s => s.mounted && !s.overlay
const usable = (s, sockets) => s.composer && !s.overlay && sockets.live.size > 0

async function openSession(page, sockets) {
  const t = {}
  const startProject = Date.now()
  // Selecting the project is skipped when the app restored it already.
  const rowLocator = opts.row
    ? page.getByText(opts.row, { exact: true }).first()
    : page.locator('[data-canvas-worktree-row]').first()
  if (!(await rowLocator.isVisible().catch(() => false))) {
    await page
      .locator('button')
      .filter({ hasText: new RegExp(`^.?${opts.project}$`) })
      .first()
      .click({ timeout: TIMEOUT })
  }
  // Without --row, the project tap opens the chat itself.
  if (opts.row) await rowLocator.waitFor({ state: 'visible', timeout: TIMEOUT })
  t.projectToRowsMs = Date.now() - startProject
  const startRow = Date.now()
  if (opts.row) await rowLocator.click()
  await waitFor(page, usable, 'composer', sockets)
  t.rowToComposerMs = Date.now() - startRow
  return t
}

async function runCold(browser) {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] })
  const page = await ctx.newPage()
  await throttle(page)
  const sockets = await trackSockets(page)
  const start = Date.now()
  await page.goto(opts.url, { waitUntil: 'commit' })
  await waitFor(page, shellReady, 'shell', sockets)
  const shellMs = Date.now() - start
  const s = await openSession(page, sockets)
  const total = Date.now() - start
  return {
    ctx,
    page,
    sockets,
    result: { shellMs, ...s, openToComposerMs: total },
  }
}

async function runWarm(ctx, page, sockets) {
  const start = Date.now()
  await page.reload({ waitUntil: 'commit' })
  await waitFor(page, shellReady, 'shell', sockets)
  const shellAt = Date.now() - start
  // The app may restore the open session on its own (its chunk loads
  // lazily, so give it a grace period); otherwise the user taps the row.
  // The grace wait is not counted for builds that do not restore.
  const RESTORE_GRACE_MS = 3000
  let restored = false
  const t0 = Date.now()
  while (Date.now() - t0 < RESTORE_GRACE_MS) {
    const s = await probe(page).catch(() => null)
    if (s && usable(s, sockets)) {
      restored = true
      break
    }
    await page.waitForTimeout(20)
  }
  if (restored) {
    return {
      shellMs: shellAt,
      restoredSession: true,
      openToComposerMs: Date.now() - start,
    }
  }
  const s = await openSession(page, sockets)
  return {
    shellMs: shellAt,
    restoredSession: false,
    ...s,
    openToComposerMs: shellAt + s.projectToRowsMs + s.rowToComposerMs,
  }
}

async function runResume(page, sockets) {
  await waitFor(page, usable, 'pre-resume', sockets)
  let loads = 0
  const onLoad = () => loads++
  page.on('load', onLoad)
  // Cut the socket like iOS does, and keep the server unreachable for
  // DROP_MS (new sockets and HTTP fail) to model the time the phone needs
  // to resume.
  sockets.blocked = true
  await page.route('**/api/**', route =>
    sockets.blocked ? route.abort() : route.continue()
  )
  for (const ws of [...sockets.live])
    await ws.close({ code: 1006, reason: 'drop' })
  sockets.live.clear()

  // Sample the UI while the socket is down.
  let overlayMs = 0
  let pillSeen = false
  let composerHiddenMs = 0
  const sample = async () => {
    const s = await probe(page).catch(() => ({
      overlay: true,
      composer: false,
      pill: false,
    }))
    if (s.overlay) overlayMs += 20
    if (!s.composer) composerHiddenMs += 20
    if (s.pill) pillSeen = true
    return s
  }
  const dropStart = Date.now()
  while (Date.now() - dropStart < DROP_MS) {
    await sample()
    await page.waitForTimeout(20)
  }
  sockets.blocked = false
  const back = Date.now()
  for (;;) {
    const s = await sample()
    if (s.composer && !s.overlay && sockets.live.size > 0) break
    if (Date.now() - back > TIMEOUT) throw new Error('timeout: resume')
    await page.waitForTimeout(20)
  }
  const backToUsableMs = Date.now() - back
  // The pill can outlive the socket while the page catches up (issue #81).
  let pillAfterUsable = false
  for (;;) {
    const s = await sample()
    if (!s.pill) break
    pillAfterUsable = true
    if (Date.now() - back > TIMEOUT) throw new Error('timeout: pill')
    await page.waitForTimeout(20)
  }
  page.off('load', onLoad)
  await page.unroute('**/api/**')
  return {
    backToUsableMs,
    backToPillGoneMs: Date.now() - back,
    pillAfterUsable,
    blockingOverlayMs: overlayMs,
    composerHiddenMs,
    pageReloaded: loads > 0,
    pillSeen,
  }
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

const browser = await engine.launch()
const rows = []
for (let i = 0; i < RUNS; i++) {
  const run = {}
  const { ctx, page, sockets, result } = await runCold(browser)
  if (SCENARIOS.has('cold')) run.cold = result
  if (SCENARIOS.has('warm')) run.warm = await runWarm(ctx, page, sockets)
  if (SCENARIOS.has('resume')) run.resume = await runResume(page, sockets)
  rows.push(run)
  console.error(`run ${i + 1}/${RUNS}`, JSON.stringify(run))
  await ctx.close()
}
await browser.close()

const summary = {}
for (const scen of Object.keys(rows[0])) {
  summary[scen] = {}
  for (const k of Object.keys(rows[0][scen])) {
    const vals = rows.map(r => r[scen][k])
    summary[scen][k] =
      typeof vals[0] === 'number'
        ? median(vals)
        : vals.filter(Boolean).length + `/${vals.length}`
  }
}
const out = {
  label: opts.label,
  url: opts.url,
  browser: opts.browser,
  rttMs: RTT,
  downKbps: Number(opts['down-kbps']),
  cpu: CPU,
  runs: RUNS,
  median: summary,
  rows,
}
console.log(JSON.stringify({ label: out.label, median: summary }, null, 2))
if (opts.json) writeFileSync(opts.json, JSON.stringify(out, null, 2))
