import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/dictation', async importOriginal => ({
  ...(await importOriginal<typeof DictationModule>()),
  dictationSocketUrl: () => 'ws://test/api/dictation',
}))

import type * as DictationModule from '@/lib/dictation'
import { useDictation } from './useDictation'

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static last: FakeSocket | null = null
  readyState = FakeSocket.CONNECTING
  binaryType = 'blob'
  sent: unknown[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  constructor(public url: string) {
    FakeSocket.last = this
  }
  send(data: unknown) {
    this.sent.push(data)
  }
  close() {
    this.readyState = FakeSocket.CLOSED
  }
  open() {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
  }
  receive(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) })
  }
}

let processor: { onaudioprocess: ((e: unknown) => void) | null; connect: () => void; disconnect: () => void }
const track = { stop: vi.fn() }

class FakeAudioContext {
  sampleRate = 16_000
  state = 'running'
  destination = {}
  createMediaStreamSource() {
    return { connect: vi.fn() }
  }
  createScriptProcessor() {
    processor = { onaudioprocess: null, connect: vi.fn(), disconnect: vi.fn() }
    return processor
  }
  resume = vi.fn(async () => undefined)
  close = vi.fn(async () => undefined)
}

function socket(): FakeSocket {
  if (!FakeSocket.last) throw new Error('no WebSocket was opened')
  return FakeSocket.last
}

function speak(samples: number[]) {
  processor.onaudioprocess?.({
    inputBuffer: { getChannelData: () => new Float32Array(samples) },
  })
}

describe('useDictation', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('AudioContext', FakeAudioContext)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) },
    })
    track.stop.mockClear()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('streams PCM, reports text as it arrives, and ends on the final text', async () => {
    const onText = vi.fn()
    const onError = vi.fn()
    const { result } = renderHook(() => useDictation({ onText, onError }))

    await act(() => result.current.start())
    expect(result.current.state).toBe('recording')
    const ws = socket()
    expect(ws.url).toBe('ws://test/api/dictation')

    speak([0.5, -0.5]) // before the socket opens: queued, not lost
    act(() => ws.open())
    speak([1])
    expect(ws.sent).toHaveLength(2)
    const first = new DataView(ws.sent[0] as ArrayBuffer)
    expect([first.getInt16(0, true), first.getInt16(2, true)]).toEqual([16383, -16384])

    act(() => ws.receive({ type: 'partial', committed: 'fix the', partial: 'bug' }))
    expect(onText).toHaveBeenLastCalledWith('fix the bug', false)

    act(() => result.current.stop())
    expect(result.current.state).toBe('finishing')
    expect(track.stop).toHaveBeenCalled()
    expect(ws.sent.at(-1)).toBe('{"type":"stop"}')

    act(() => ws.receive({ type: 'final', text: 'Fix the bug.' }))
    expect(onText).toHaveBeenLastCalledWith('Fix the bug.', true)
    expect(result.current.state).toBe('idle')
    expect(onError).not.toHaveBeenCalled()
  })

  it('sends stop once the socket opens when the user stops before it connected', async () => {
    const { result } = renderHook(() =>
      useDictation({ onText: vi.fn(), onError: vi.fn() })
    )
    await act(() => result.current.start())
    act(() => result.current.stop())
    const ws = socket()
    act(() => ws.open())
    expect(ws.sent).toEqual(['{"type":"stop"}'])
  })

  it('surfaces a server error and releases the mic', async () => {
    const onError = vi.fn()
    const { result } = renderHook(() => useDictation({ onText: vi.fn(), onError }))
    await act(() => result.current.start())
    act(() => socket().open())
    act(() => socket().receive({ type: 'error', message: 'speech server down' }))
    expect(onError).toHaveBeenCalledWith('speech server down')
    expect(track.stop).toHaveBeenCalled()
    expect(result.current.state).toBe('idle')
  })

  it('reports a denied microphone without opening a socket', async () => {
    FakeSocket.last = null
    const denied = new DOMException('no', 'NotAllowedError')
    vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(denied)
    const onError = vi.fn()
    const { result } = renderHook(() => useDictation({ onText: vi.fn(), onError }))
    await act(() => result.current.start())
    expect(onError).toHaveBeenCalledWith('Microphone permission was denied.')
    expect(FakeSocket.last).toBeNull()
    expect(result.current.state).toBe('idle')
  })

  it('cancel ends a live dictation silently, without sending stop (#79)', async () => {
    const onText = vi.fn()
    const onError = vi.fn()
    const { result } = renderHook(() => useDictation({ onText, onError }))
    await act(() => result.current.start())
    const ws = socket()
    act(() => ws.open())
    act(() => result.current.cancel())
    expect(result.current.state).toBe('idle')
    expect(track.stop).toHaveBeenCalled()
    expect(ws.readyState).toBe(FakeSocket.CLOSED)
    expect(ws.sent).not.toContain('{"type":"stop"}')
    act(() => ws.receive({ type: 'final', text: 'late' }))
    expect(onText).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

  it('gives up if the final text never arrives', async () => {
    vi.useFakeTimers()
    const onError = vi.fn()
    const { result } = renderHook(() => useDictation({ onText: vi.fn(), onError }))
    await act(() => result.current.start())
    act(() => socket().open())
    act(() => result.current.stop())
    act(() => vi.advanceTimersByTime(15_000))
    expect(onError).toHaveBeenCalledWith('The speech server did not finish in time.')
    expect(result.current.state).toBe('idle')
  })
})
