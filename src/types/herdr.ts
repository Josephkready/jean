import type { ChatMessage } from './chat'

export type HerdrSessionStatus =
  | 'idle'
  | 'working'
  | 'blocked'
  | 'done'
  | 'closed'
  | 'unknown'
  | (string & {})

export interface HerdrSession {
  sessionId: string
  paneId: string
  workspaceId: string
  workspaceName?: string | null
  title: string
  agent: string
  status: HerdrSessionStatus
  cwd: string
  isLive: boolean
  /** Unix timestamp in seconds of the most recent pane or transcript activity. */
  lastActivityAt: number
  /** Unix timestamp in seconds when the pane was first observed closed. */
  closedAt?: number | null
}

export interface HerdrSessionsResponse {
  installed: boolean
  available: boolean
  sessions: HerdrSession[]
}

export interface HerdrTranscriptResponse {
  sessionId: string
  cwd: string
  messages: ChatMessage[]
  lastActivityAt: number
  transcriptFound: boolean
  /** Older history was left out of `messages`. */
  truncated: boolean
}
