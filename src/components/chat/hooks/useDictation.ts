import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DICTATION_SAMPLE_RATE,
  Downsampler,
  dictationSocketUrl,
  floatToPcm16,
  parseDictationMessage,
} from '@/lib/dictation'

export type DictationState = 'idle' | 'starting' | 'recording' | 'finishing'

interface UseDictationOptions {
  /** Called with the whole text so far; `done` is true for the final text. */
  onText: (text: string, done: boolean) => void
  onError: (message: string) => void
}

/** Read the phase through a ref without TypeScript narrowing it to the value seen earlier. */
const phaseOf = (ref: { current: DictationState }): DictationState => ref.current

/** How long to wait for the final text after Stop before giving up. */
const FINAL_TIMEOUT_MS = 15_000

/**
 * Stream the microphone to the live speech-to-text socket (see
 * `@/lib/dictation`). One dictation at a time: `start()` from idle, `stop()`
 * while recording.
 *
 * Audio capture uses a ScriptProcessorNode: deprecated, but it works on every
 * engine Jean runs in (iOS Safari, WebKitGTK, Chromium) without loading a
 * worklet module, and 4096-sample blocks at 16 kHz are only 256 ms apart.
 */
export function useDictation({ onText, onError }: UseDictationOptions) {
  const [state, setState] = useState<DictationState>('idle')
  const stateRef = useRef<DictationState>('idle')
  const callbacks = useRef({ onText, onError })
  useEffect(() => {
    callbacks.current = { onText, onError }
  }, [onText, onError])

  const wsRef = useRef<WebSocket | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const ctxRef = useRef<AudioContext | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const queueRef = useRef<ArrayBuffer[]>([])
  const finalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Bumped by every start and cleanup; a start() with a stale generation is abandoned. */
  const genRef = useRef(0)

  const setPhase = useCallback((next: DictationState) => {
    stateRef.current = next
    setState(next)
  }, [])

  const stopAudio = useCallback(() => {
    processorRef.current?.disconnect()
    processorRef.current = null
    streamRef.current?.getTracks().forEach(track => track.stop())
    streamRef.current = null
    const ctx = ctxRef.current
    ctxRef.current = null
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined)
  }, [])

  const cleanup = useCallback(() => {
    genRef.current++
    stopAudio()
    if (finalTimerRef.current) clearTimeout(finalTimerRef.current)
    finalTimerRef.current = null
    queueRef.current = []
    const ws = wsRef.current
    wsRef.current = null
    if (ws) {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close()
      }
    }
    setPhase('idle')
  }, [setPhase, stopAudio])

  const fail = useCallback(
    (message: string) => {
      cleanup()
      callbacks.current.onError(message)
    },
    [cleanup]
  )

  const sendAudio = useCallback((pcm: ArrayBuffer) => {
    const ws = wsRef.current
    if (ws?.readyState === WebSocket.OPEN) ws.send(pcm)
    else if (ws?.readyState === WebSocket.CONNECTING) queueRef.current.push(pcm)
  }, [])

  const start = useCallback(async () => {
    if (stateRef.current !== 'idle') return
    const gen = ++genRef.current
    if (!navigator.mediaDevices?.getUserMedia) {
      callbacks.current.onError(
        'This browser does not give Jean the microphone. Web access needs HTTPS.'
      )
      return
    }
    setPhase('starting')

    // Create the AudioContext inside the click, before any await: iOS only
    // lets audio start from a user gesture. 16 kHz when the engine allows it,
    // so no resampling is needed.
    let ctx: AudioContext
    try {
      ctx = new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE })
    } catch {
      ctx = new AudioContext()
    }
    ctxRef.current = ctx

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
    } catch (err) {
      // A stale attempt must not tear down a newer dictation.
      if (genRef.current !== gen) return
      fail(
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Microphone permission was denied.'
          : `Could not open the microphone: ${String(err)}`
      )
      return
    }
    if (genRef.current !== gen) {
      // Stopped or unmounted while the permission prompt was open.
      stream.getTracks().forEach(track => track.stop())
      return
    }
    streamRef.current = stream

    let source: MediaStreamAudioSourceNode
    try {
      source = ctx.createMediaStreamSource(stream)
    } catch {
      // Firefox cannot connect a mic to a context at another sample rate.
      void ctx.close().catch(() => undefined)
      ctx = new AudioContext()
      ctxRef.current = ctx
      source = ctx.createMediaStreamSource(stream)
    }
    if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined)
    // stop() may have run during resume; its cleanup already closed the context and mic.
    if (genRef.current !== gen) return
    if (phaseOf(stateRef) !== 'starting') {
      // Stopped while the audio context was resuming; stop() already cleaned up.
      return
    }

    const downsampler =
      ctx.sampleRate === DICTATION_SAMPLE_RATE ? null : new Downsampler(ctx.sampleRate)
    const processor = ctx.createScriptProcessor(4096, 1, 1)
    processor.onaudioprocess = event => {
      const input = event.inputBuffer.getChannelData(0)
      const samples = downsampler ? downsampler.push(input) : input
      if (samples.length) sendAudio(floatToPcm16(samples))
    }
    source.connect(processor)
    // A processor only runs while connected to the output; it writes silence.
    processor.connect(ctx.destination)
    processorRef.current = processor

    const ws = new WebSocket(dictationSocketUrl())
    ws.binaryType = 'arraybuffer'
    wsRef.current = ws
    ws.onopen = () => {
      for (const pcm of queueRef.current) ws.send(pcm)
      queueRef.current = []
      if (stateRef.current === 'finishing') ws.send(JSON.stringify({ type: 'stop' }))
    }
    ws.onmessage = event => {
      const msg = parseDictationMessage(event.data)
      if (!msg) return
      if (msg.type === 'error') {
        fail(msg.message)
      } else if (msg.type === 'final') {
        callbacks.current.onText(msg.text, true)
        cleanup()
      } else {
        callbacks.current.onText(msg.text, false)
      }
    }
    ws.onerror = () => fail('Lost the connection to the speech server.')
    ws.onclose = () => {
      if (wsRef.current === ws) fail('The speech server closed the connection.')
    }
    setPhase('recording')
  }, [cleanup, fail, sendAudio, setPhase])

  const stop = useCallback(() => {
    if (stateRef.current === 'starting') {
      cleanup()
      return
    }
    if (stateRef.current !== 'recording') return
    stopAudio()
    setPhase('finishing')
    const ws = wsRef.current
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'stop' }))
    finalTimerRef.current = setTimeout(
      () => fail('The speech server did not finish in time.'),
      FINAL_TIMEOUT_MS
    )
  }, [cleanup, fail, setPhase, stopAudio])

  /** End dictation now without waiting for or reporting any more text (the
   * message was sent while listening; #79). */
  const cancel = useCallback(() => {
    if (stateRef.current !== 'idle') cleanup()
  }, [cleanup])

  // Release the mic if the chat input unmounts mid-dictation.
  useEffect(() => cleanup, [cleanup])

  return { state, start, stop, cancel }
}
