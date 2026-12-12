import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/environment', () => ({ isLocalBackend: vi.fn(() => false) }))
vi.mock('@/lib/transport', () => ({
  backendWebSocketUrl: vi.fn(
    (path: string) => `wss://jean.example.net/${path}?token=t0k`
  ),
}))

import { isLocalBackend } from '@/lib/environment'
import {
  DICTATION_HINTS,
  Downsampler,
  composeDictation,
  dictationSocketUrl,
  floatToPcm16,
  parseDictationMessage,
} from './dictation'

describe('parseDictationMessage', () => {
  it('joins committed and still-changing words', () => {
    expect(
      parseDictationMessage(
        JSON.stringify({ type: 'partial', committed: 'add a mic', partial: ' button ' })
      )
    ).toEqual({ type: 'partial', text: 'add a mic button' })
    expect(
      parseDictationMessage(JSON.stringify({ type: 'partial', committed: '', partial: 'hi' }))
    ).toEqual({ type: 'partial', text: 'hi' })
  })

  it('drops whisper\'s half-heard-word marks from the partial words only', () => {
    const partial = (committed: string, still: string) =>
      parseDictationMessage(JSON.stringify({ type: 'partial', committed, partial: still }))
    expect(partial('show the', 'wo -')).toEqual({ type: 'partial', text: 'show the wo' })
    expect(partial('I can fix', 'anything that...')).toEqual({
      type: 'partial',
      text: 'I can fix anything that',
    })
    expect(partial('wait…', 'and \u2026')).toEqual({ type: 'partial', text: 'wait… and' })
    expect(partial('a well-known', 'end-to-end test')).toEqual({
      type: 'partial',
      text: 'a well-known end-to-end test',
    })
  })

  it('reads final and error frames', () => {
    expect(parseDictationMessage('{"type":"final","text":" done. "}')).toEqual({
      type: 'final',
      text: 'done.',
    })
    expect(parseDictationMessage('{"type":"error","message":"capped"}')).toEqual({
      type: 'error',
      message: 'capped',
    })
    expect(parseDictationMessage('{"type":"error"}')).toEqual({
      type: 'error',
      message: 'Speech server error',
    })
  })

  it('ignores binary, malformed and unknown frames', () => {
    expect(parseDictationMessage(new ArrayBuffer(2))).toBeNull()
    expect(parseDictationMessage('not json')).toBeNull()
    expect(parseDictationMessage('{"type":"heartbeat"}')).toBeNull()
  })
})

describe('composeDictation', () => {
  it('inserts between the text around the cursor with single spaces', () => {
    expect(composeDictation('Fix', 'the login bug', 'today')).toEqual({
      value: 'Fix the login bug today',
      caret: 'Fix the login bug'.length,
    })
    expect(composeDictation('Fix ', 'it', ' now')).toEqual({
      value: 'Fix it now',
      caret: 4 + 2,
    })
  })

  it('needs no spaces in an empty input', () => {
    expect(composeDictation('', 'hello', '')).toEqual({ value: 'hello', caret: 5 })
  })

  it('leaves the input unchanged while nothing has been heard', () => {
    expect(composeDictation('draft', '', ' tail')).toEqual({
      value: 'draft tail',
      caret: 5,
    })
  })
})

describe('Downsampler', () => {
  it('averages 48 kHz down to 16 kHz', () => {
    const d = new Downsampler(48_000)
    expect(Array.from(d.push(new Float32Array([0.3, 0.6, 0.9, -0.3, -0.6, -0.9]))))
      .toEqual([expect.closeTo(0.6, 5), expect.closeTo(-0.6, 5)])
  })

  it('keeps its position across chunk edges so 44.1 kHz does not drift', () => {
    const d = new Downsampler(44_100)
    let out = 0
    for (let i = 0; i < 100; i++) out += d.push(new Float32Array(4096).fill(0.5)).length
    // 409,600 input samples at 44.1 kHz = 148,607.7 output samples at 16 kHz
    expect(out).toBe(Math.floor((409_600 * 16_000) / 44_100))
  })

  it('passes 16 kHz through unchanged', () => {
    const input = new Float32Array([0.1, 0.2, 0.3])
    expect(Array.from(new Downsampler(16_000).push(input))).toEqual(Array.from(input))
  })
})

describe('floatToPcm16', () => {
  it('writes little-endian int16 and clamps out-of-range samples', () => {
    const view = new DataView(floatToPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5])))
    const read = (i: number) => view.getInt16(i * 2, true)
    expect([0, 1, 2, 3, 4, 5].map(read)).toEqual([0, 32767, -32768, 32767, -32768, 16383])
  })
})

describe('dictationSocketUrl', () => {
  it('uses the jean-server relay for web access, keeping the token', () => {
    vi.mocked(isLocalBackend).mockReturnValue(false)
    const url = new URL(dictationSocketUrl())
    expect(url.origin + url.pathname).toBe('wss://jean.example.net/api/dictation')
    expect(url.searchParams.get('token')).toBe('t0k')
    expect(url.searchParams.get('prompt')).toBe(DICTATION_HINTS)
  })

  it('talks to apl-speech on localhost from the local desktop app', () => {
    vi.mocked(isLocalBackend).mockReturnValue(true)
    const url = new URL(dictationSocketUrl())
    expect(url.origin + url.pathname).toBe('ws://127.0.0.1:8853/v1/audio/stream')
    expect(url.searchParams.get('prompt')).toBe(DICTATION_HINTS)
    expect(url.searchParams.has('token')).toBe(false)
  })
})
