import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { invoke } from '@/lib/transport'
import type {
  HerdrSession,
  HerdrSessionsResponse,
  HerdrTranscriptResponse,
} from '@/types/herdr'

export const herdrQueryKeys = {
  all: ['herdr'] as const,
  sessions: () => [...herdrQueryKeys.all, 'sessions'] as const,
  transcript: (sessionId: string, cwd: string) =>
    [...herdrQueryKeys.all, 'transcript', sessionId, cwd] as const,
}

const NOT_INSTALLED_RESPONSE: HerdrSessionsResponse = {
  installed: false,
  available: false,
  sessions: [],
}

export function useHerdrSessions() {
  return useQuery({
    queryKey: herdrQueryKeys.sessions(),
    queryFn: async (): Promise<HerdrSessionsResponse> => {
      try {
        const result = await invoke<HerdrSessionsResponse>(
          'list_herdr_sessions'
        )
        return result ?? NOT_INSTALLED_RESPONSE
      } catch (error) {
        // A failed poll is not "not installed": react-query keeps the
        // previous data and the next interval tries again.
        console.warn('list_herdr_sessions failed', error)
        throw error
      }
    },
    staleTime: 5_000,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: query =>
      query.state.data?.installed === false ? false : 10_000,
  })
}

export function useHerdrTranscript(session: HerdrSession | null) {
  const query = useQuery({
    queryKey: session
      ? herdrQueryKeys.transcript(session.sessionId, session.cwd)
      : [...herdrQueryKeys.all, 'transcript', 'none'],
    queryFn: async (): Promise<HerdrTranscriptResponse> => {
      if (!session) {
        return {
          sessionId: '',
          cwd: '',
          messages: [],
          lastActivityAt: 0,
          transcriptFound: false,
          truncated: false,
        }
      }
      return invoke<HerdrTranscriptResponse>('read_herdr_session', {
        sessionId: session.sessionId,
        cwd: session.cwd,
      })
    },
    enabled: Boolean(session),
    staleTime: 2_000,
    retry: false,
    refetchInterval:
      session?.isLive && session.status === 'working' ? 15_000 : false,
  })

  // The interval stops once the agent leaves "working", so also refetch when
  // the session's activity or status moves, or the last reply would be missed.
  const sessionId = session?.sessionId
  const stamp = `${session?.status}|${session?.lastActivityAt}`
  const previous = useRef({ sessionId, stamp })
  const { refetch } = query
  useEffect(() => {
    const last = previous.current
    previous.current = { sessionId, stamp }
    if (sessionId && last.sessionId === sessionId && last.stamp !== stamp) {
      void refetch()
    }
  }, [sessionId, stamp, refetch])

  return query
}
