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
      } catch {
        // When herdr is not installed or unavailable, surface no errors.
        return NOT_INSTALLED_RESPONSE
      }
    },
    staleTime: 5_000,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: query => (query.state.data?.installed ? 10_000 : false),
  })
}

export function useHerdrTranscript(session: HerdrSession | null) {
  return useQuery({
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
      session?.isLive && session.status === 'working' ? 5_000 : false,
  })
}
