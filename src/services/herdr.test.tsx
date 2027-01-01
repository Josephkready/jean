import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, useState, type ReactNode } from 'react'
import { invoke } from '@/lib/transport'
import type { HerdrSession } from '@/types/herdr'
import { useHerdrSessions, useHerdrTranscript } from './herdr'

vi.mock('@/lib/transport', () => ({
  invoke: vi.fn(),
}))

const mockedInvoke = vi.mocked(invoke)

function Wrapper({ children }: { children: ReactNode }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  )
  return createElement(QueryClientProvider, { client }, children)
}

const NOT_INSTALLED = { installed: false, available: false, sessions: [] }

/** Invoke calls made by polling alone, over one minute after the first load. */
async function countPolls(hook: () => unknown) {
  renderHook(hook, { wrapper: Wrapper })
  await vi.advanceTimersByTimeAsync(0)
  expect(mockedInvoke).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(60_000)
  return mockedInvoke.mock.calls.length - 1
}

describe('herdr polling', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['installed', true, 6],
    ['not installed', false, 0],
  ])(
    'polls the session list when herdr is %s',
    async (_n, installed, polls) => {
      mockedInvoke.mockResolvedValue({ ...NOT_INSTALLED, installed })
      expect(await countPolls(() => useHerdrSessions())).toBe(polls)
    }
  )

  it.each([
    ['live and working', true, 'working', 4],
    ['idle', true, 'idle', 0],
    ['closed', false, 'working', 0],
  ])(
    'polls the transcript of a %s session accordingly',
    async (_n, isLive, status, polls) => {
      mockedInvoke.mockResolvedValue({ messages: [] })
      const session = {
        sessionId: 's1',
        cwd: '/srv/app',
        isLive,
        status,
      } as HerdrSession
      expect(await countPolls(() => useHerdrTranscript(session))).toBe(polls)
    }
  )
})

describe('useHerdrSessions', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
  })

  it('keeps previous data and keeps polling when a poll fails', async () => {
    const ok = { installed: true, available: true, sessions: [] }
    mockedInvoke.mockResolvedValueOnce(ok)
    mockedInvoke.mockRejectedValue(new Error('timed out'))
    const { result } = renderHook(() => useHerdrSessions(), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.data).toEqual(ok))
    const failed = await result.current.refetch()
    expect(failed.isError).toBe(true)
    expect(failed.data).toEqual(ok)
  })

  it('does not report a failed first load as not installed', async () => {
    mockedInvoke.mockRejectedValue(new Error('timed out'))
    const { result } = renderHook(() => useHerdrSessions(), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.data).toBeUndefined()
  })

  it('returns the not-installed response when invoke resolves null', async () => {
    mockedInvoke.mockResolvedValue(null)
    const { result } = renderHook(() => useHerdrSessions(), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data).toEqual(NOT_INSTALLED)
  })
})

describe('useHerdrTranscript', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
  })

  it('stays disabled and never invokes when no session is selected', () => {
    const { result } = renderHook(() => useHerdrTranscript(null), {
      wrapper: Wrapper,
    })
    expect(result.current.fetchStatus).toBe('idle')
    expect(mockedInvoke).not.toHaveBeenCalled()
  })

  it('reads the transcript for the selected session', async () => {
    const transcript = {
      sessionId: 's1',
      cwd: '/srv/app',
      messages: [],
      lastActivityAt: 5,
      transcriptFound: true,
      truncated: false,
    }
    mockedInvoke.mockResolvedValue(transcript)
    const session = {
      sessionId: 's1',
      cwd: '/srv/app',
      isLive: false,
      status: 'closed',
    } as HerdrSession
    const { result } = renderHook(() => useHerdrTranscript(session), {
      wrapper: Wrapper,
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(mockedInvoke).toHaveBeenCalledWith('read_herdr_session', {
      sessionId: 's1',
      cwd: '/srv/app',
    })
    expect(result.current.data).toEqual(transcript)
  })

  it.each([
    ['status', { status: 'idle' }],
    ['last activity', { lastActivityAt: 20 }],
  ])('refetches when the session %s changes', async (_name, change) => {
    mockedInvoke.mockResolvedValue({ messages: [] })
    const session = {
      sessionId: 's1',
      cwd: '/srv/app',
      isLive: true,
      status: 'working',
      lastActivityAt: 10,
    } as HerdrSession
    const { rerender } = renderHook(
      (props: HerdrSession) => useHerdrTranscript(props),
      { wrapper: Wrapper, initialProps: session }
    )
    await waitFor(() => expect(mockedInvoke).toHaveBeenCalledTimes(1))
    rerender({ ...session, ...change })
    await waitFor(() => expect(mockedInvoke).toHaveBeenCalledTimes(2))
  })
})
