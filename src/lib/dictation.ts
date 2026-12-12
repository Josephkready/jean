/**
 * Live dictation: the chat mic button streams the microphone to apl-speech's
 * live speech-to-text socket and writes the text into the chat input while
 * the user talks.
 *
 * Wire protocol (owned by apl-speech, `apl/speech/live_stt.py`):
 * - client sends binary frames: PCM s16le, mono, 16 kHz
 * - client sends `{"type":"stop"}` when the user stops
 * - server sends `{"type":"partial","committed","partial"}` about twice a
 *   second, then `{"type":"final","text"}`, or `{"type":"error","message"}`
 *
 * The native desktop app talks to apl-speech on localhost directly. Web
 * access (the phone) goes through jean-server's `/api/dictation` relay,
 * because apl-speech only listens on 127.0.0.1 of the Jean host.
 */
import { isLocalBackend } from '@/lib/environment'
import { backendWebSocketUrl } from '@/lib/transport'

export const DICTATION_SAMPLE_RATE = 16_000

/** apl-speech's live socket on the Jean host. Hard-coded: no settings. */
export const LOCAL_DICTATION_URL = 'ws://127.0.0.1:8853/v1/audio/stream'

/** Words whisper mishears without a hint ("Jean" comes out as "Gene"). */
export const DICTATION_HINTS = 'Jean, worktree, Claude, Codex, repo, PR'

export function dictationSocketUrl(): string {
  const url = new URL(
    isLocalBackend() ? LOCAL_DICTATION_URL : backendWebSocketUrl('api/dictation')
  )
  url.searchParams.set('prompt', DICTATION_HINTS)
  return url.toString()
}

/** Whisper marks a word it has only half heard with a trailing "..." or
 * " -" ("show the wo -"). The next update replaces the partial words, so
 * the marks only flicker in the input; drop them. Committed text is final
 * and is left as it is. */
function cleanPartial(text: string): string {
  return text.replace(/\s*(?:\.\.\.|\u2026|-)\s*$/u, '')
}

export type DictationMessage =
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'error'; message: string }

/** Parse one server frame. Partial text is the committed words, then the
 * words that may still change. Unknown or malformed frames return null. */
export function parseDictationMessage(data: unknown): DictationMessage | null {
  if (typeof data !== 'string') return null
  let msg: Record<string, unknown>
  try {
    msg = JSON.parse(data) as Record<string, unknown>
  } catch {
    return null
  }
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  switch (msg.type) {
    case 'partial':
      return {
        type: 'partial',
        text: [str(msg.committed), cleanPartial(str(msg.partial))]
          .map(s => s.trim())
          .filter(Boolean)
          .join(' '),
      }
    case 'final':
      return { type: 'final', text: str(msg.text).trim() }
    case 'error':
      return {
        type: 'error',
        message: str(msg.message) || 'Speech server error',
      }
    default:
      return null
  }
}

/**
 * Box-filter downsampler for when the browser will not run an AudioContext
 * at 16 kHz (Firefox cannot connect a mic stream to a context at a different
 * rate). Keeps its position across chunks, so a 44.1 kHz stream does not
 * drift or drop samples at chunk edges.
 */
export class Downsampler {
  private readonly step: number
  private sum = 0
  private count = 0
  private consumed = 0
  private nextBoundary: number

  constructor(inRate: number, outRate = DICTATION_SAMPLE_RATE) {
    this.step = Math.max(1, inRate / outRate)
    this.nextBoundary = this.step
  }

  push(input: Float32Array): Float32Array {
    const out = new Float32Array(Math.ceil(input.length / this.step) + 1)
    let n = 0
    for (const sample of input) {
      this.sum += sample
      this.count += 1
      this.consumed += 1
      if (this.consumed >= this.nextBoundary) {
        out[n++] = this.sum / this.count
        this.sum = 0
        this.count = 0
        this.nextBoundary += this.step
      }
    }
    return out.subarray(0, n)
  }
}

/** Float samples in [-1, 1] to little-endian signed 16-bit PCM. */
export function floatToPcm16(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2)
  const view = new DataView(buffer)
  samples.forEach((s, i) => {
    const clamped = Math.max(-1, Math.min(1, s))
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
  })
  return buffer
}

/** Put dictated text between the text that was before and after the cursor
 * when dictation started, with one space on each side where needed. */
export function composeDictation(
  before: string,
  text: string,
  after: string
): { value: string; caret: number } {
  if (!text) return { value: before + after, caret: before.length }
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const trail = after && !/^\s/.test(after) ? ' ' : ''
  const head = before + lead + text
  return { value: head + trail + after, caret: head.length }
}
