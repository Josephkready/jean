import { describe, expect, it } from 'vitest'

const liveUrl = process.env.JEAN_LIVE_URL
const liveToken = process.env.JEAN_LIVE_TOKEN ?? ''

/** Live seams: run with JEAN_LIVE_URL=http://127.0.0.1:3456 JEAN_LIVE_TOKEN=... against a running server. Skipped otherwise. */
describe.skipIf(!liveUrl)('Web Access reconnect seams (live)', () => {
  const base = `${(liveUrl ?? '').replace(/\/+$/, '')}/`

  it('answers /healthz with 200', async () => {
    const res = await fetch(new URL('healthz', base))
    expect(res.status).toBe(200)
  })

  it('accepts the token at /api/auth', async () => {
    const url = new URL('api/auth', base)
    url.searchParams.set('token', liveToken)
    const res = await fetch(url)
    expect(res.ok).toBe(true)
    expect(((await res.json()) as { ok?: boolean }).ok).toBe(true)
  })

  it('delivers a heartbeat on a real WebSocket', async () => {
    const url = new URL('ws', base)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('token', liveToken)
    const ws = new WebSocket(url.toString())
    try {
      const type = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('no heartbeat within 25s')),
          25_000
        )
        ws.onmessage = event => {
          const msg = JSON.parse(String(event.data)) as { type: string }
          if (msg.type === 'heartbeat') {
            clearTimeout(timer)
            resolve(msg.type)
          }
        }
        ws.onerror = () => {
          clearTimeout(timer)
          reject(new Error('websocket error'))
        }
      })
      expect(type).toBe('heartbeat')
    } finally {
      ws.close()
    }
  })
})
