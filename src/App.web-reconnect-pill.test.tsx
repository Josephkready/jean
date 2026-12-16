import { act, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@/test/test-utils'
import type * as Environment from '@/lib/environment'
import type * as Transport from '@/lib/transport'
import { RECONNECTING_PILL_DELAY_MS } from '@/components/layout/ReconnectingPill'
import { resyncAfterReconnect } from '@/services/reconnect-resync'
import App from './App'

interface Handlers {
  disconnected: () => void
  reconnected: () => Promise<void>
}

const h = vi.hoisted(() => ({
  handlers: null as unknown,
  connected: true,
  preloaded: true,
}))

vi.mock('@/lib/build-info', () => ({
  CLIENT_BUILD_INFO: { appVersion: 'test' },
  CLIENT_WEB_BUILD_ID: 'test',
}))

vi.mock('@/lib/environment', async importOriginal => ({
  ...(await importOriginal<typeof Environment>()),
  isNativeApp: () => false,
}))

vi.mock('@/services/reconnect-resync', () => ({
  resyncAfterReconnect: vi.fn(async () => undefined),
}))

vi.mock('@/lib/transport', async importOriginal => ({
  ...(await importOriginal<typeof Transport>()),
  connectTransport: vi.fn(),
  invoke: vi.fn(async (command: string) =>
    command === 'get_server_platform'
      ? 'linux'
      : command === 'check_resumable_sessions'
        ? []
        : null
  ),
  invokeForServer: vi.fn(async () => null),
  listen: vi.fn(async () => () => undefined),
  preloadInitialData: vi.fn(async () => null),
  usesWebSocketBackend: () => true,
  useWsConnectionStatus: () => h.preloaded || h.connected,
  useWsConnectionChecking: () => false,
  useWsAuthError: () => false,
  hasPreloadedData: () => h.preloaded,
  isTransportConnected: () => h.connected,
  onWsRecovery: (handlers: unknown) => {
    h.handlers = handlers
    return () => undefined
  },
}))

vi.mock('./components/layout/MainWindow', () => ({
  default: () => <div>Jean UI</div>,
}))
vi.mock('./hooks/use-zoom', () => ({ useZoom: vi.fn() }))
vi.mock('./hooks/use-external-display-zoom-tip', () => ({
  useExternalDisplayZoomTip: vi.fn(),
}))

const handlers = () => h.handlers as Handlers

describe('App web reconnect pill', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    h.handlers = null
    h.connected = true
    h.preloaded = true
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows a delayed pill over the mounted UI and clears it once connected', async () => {
    render(<App />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText('Jean UI')).toBeInTheDocument()

    act(() => handlers().disconnected())
    act(() => {
      vi.advanceTimersByTime(RECONNECTING_PILL_DELAY_MS - 1)
    })
    expect(screen.queryByTestId('reconnecting-pill')).toBeNull()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(screen.getByTestId('reconnecting-pill')).toBeInTheDocument()
    // The app stays mounted; no full-screen loading screen replaces it.
    expect(screen.getByText('Jean UI')).toBeInTheDocument()
    expect(screen.queryByText(/Loading Jean/i)).toBeNull()

    h.connected = true
    await act(async () => {
      await handlers().reconnected()
    })
    expect(screen.queryByTestId('reconnecting-pill')).toBeNull()
  })

  // Issue #81: the pill covered the whole resync (run states, running turns)
  // although commands work as soon as the socket is open.
  it('clears the pill when the socket opens, before the resync finishes', async () => {
    render(<App />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    act(() => handlers().disconnected())
    act(() => {
      vi.advanceTimersByTime(RECONNECTING_PILL_DELAY_MS)
    })
    expect(screen.getByTestId('reconnecting-pill')).toBeInTheDocument()

    let finishResync: () => void = () => undefined
    vi.mocked(resyncAfterReconnect).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finishResync = resolve
        })
    )
    h.connected = true
    let resynced: Promise<void> = Promise.resolve()
    await act(async () => {
      resynced = handlers().reconnected()
      await Promise.resolve()
    })
    expect(screen.queryByTestId('reconnecting-pill')).toBeNull()

    await act(async () => {
      finishResync()
      await resynced
    })
  })

  it('keeps the pill when the socket dropped again during the resync', async () => {
    render(<App />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    act(() => handlers().disconnected())
    act(() => {
      vi.advanceTimersByTime(RECONNECTING_PILL_DELAY_MS)
    })
    expect(screen.getByTestId('reconnecting-pill')).toBeInTheDocument()

    h.connected = false
    await act(async () => {
      await handlers().reconnected()
    })
    expect(screen.getByTestId('reconnecting-pill')).toBeInTheDocument()
  })

  it('shows the full loading screen only when there is no preloaded data', async () => {
    h.preloaded = false
    h.connected = false
    render(<App />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.queryByText('Jean UI')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(/Loading/i)
  })
})
