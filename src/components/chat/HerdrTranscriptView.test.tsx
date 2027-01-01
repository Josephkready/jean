import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen } from '@/test/test-utils'
import { HerdrTranscriptView } from './HerdrTranscriptView'
import { useHerdrStore } from '@/store/herdr-store'
import { useUIStore } from '@/store/ui-store'
import type { HerdrSession, HerdrTranscriptResponse } from '@/types/herdr'

const mocks = vi.hoisted(() => ({
  isMobile: false,
  invoke: vi.fn(),
}))

vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: () => mocks.isMobile,
}))

vi.mock('@/lib/transport', () => ({
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}))

vi.mock('./MessageList', () => ({
  MessageList: ({
    messages,
    hideApproveButtons,
  }: {
    messages: { id: string; role: string; content: string }[]
    hideApproveButtons?: boolean
  }) => (
    <div
      data-testid="mock-message-list"
      data-hide-approve={String(Boolean(hideApproveButtons))}
    >
      {messages.map(msg => (
        <div key={msg.id} data-role={msg.role}>
          {msg.content}
        </div>
      ))}
    </div>
  ),
}))

const sampleSession: HerdrSession = {
  sessionId: '44444444-4444-4444-8444-444444444444',
  paneId: 'w2:p4',
  workspaceId: 'w2',
  workspaceName: 'Frontend',
  title: 'Fix mobile sidebar swipe',
  agent: 'claude',
  status: 'idle',
  cwd: '/home/dev/repos/web-client',
  isLive: true,
  lastActivityAt: Math.floor(Date.now() / 1000) - 300,
  closedAt: null,
}

describe('HerdrTranscriptView', () => {
  beforeEach(() => {
    mocks.isMobile = false
    mocks.invoke.mockReset()
    useHerdrStore.setState({ activeHerdrSession: sampleSession })
    useUIStore.setState({ leftSidebarVisible: false })
  })

  it('renders transcript messages via MessageList in read-only mode', async () => {
    const response: HerdrTranscriptResponse = {
      sessionId: sampleSession.sessionId,
      cwd: sampleSession.cwd,
      lastActivityAt: sampleSession.lastActivityAt,
      transcriptFound: true,
      messages: [
        {
          id: 'u1',
          session_id: sampleSession.sessionId,
          role: 'user',
          content: 'Why does the drawer flicker on swipe?',
          timestamp: sampleSession.lastActivityAt - 60,
          tool_calls: [],
        },
        {
          id: 'a1',
          session_id: sampleSession.sessionId,
          role: 'assistant',
          content: 'The open animation was re-triggered after drag end.',
          timestamp: sampleSession.lastActivityAt,
          tool_calls: [],
        },
      ],
    }
    mocks.invoke.mockResolvedValue(response)

    render(<HerdrTranscriptView session={sampleSession} />)

    expect(
      await screen.findByText('Why does the drawer flicker on swipe?')
    ).toBeInTheDocument()
    expect(
      screen.getByText('The open animation was re-triggered after drag end.')
    ).toBeInTheDocument()
    expect(screen.getByTestId('mock-message-list')).toHaveAttribute(
      'data-hide-approve',
      'true'
    )
    expect(screen.getByTestId('herdr-readonly-banner')).toHaveTextContent(
      'Read-only herdr transcript · live in pane w2:p4'
    )
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('shows empty state when transcript has no file yet', async () => {
    mocks.invoke.mockResolvedValue({
      sessionId: sampleSession.sessionId,
      cwd: sampleSession.cwd,
      lastActivityAt: 0,
      transcriptFound: false,
      messages: [],
    } satisfies HerdrTranscriptResponse)

    render(<HerdrTranscriptView session={sampleSession} />)

    expect(
      await screen.findByText('No transcript file found yet')
    ).toBeInTheDocument()
  })

  it('shows error state and retries when transcript fails to load', async () => {
    const user = userEvent.setup()
    mocks.invoke.mockRejectedValueOnce(new Error('Invalid herdr session ID'))

    render(<HerdrTranscriptView session={sampleSession} />)

    expect(
      await screen.findByText('Unable to load herdr transcript')
    ).toBeInTheDocument()
    expect(screen.getByText('Invalid herdr session ID')).toBeInTheDocument()

    mocks.invoke.mockResolvedValueOnce({
      sessionId: sampleSession.sessionId,
      cwd: sampleSession.cwd,
      lastActivityAt: sampleSession.lastActivityAt,
      transcriptFound: true,
      messages: [
        {
          id: 'u1',
          session_id: sampleSession.sessionId,
          role: 'user',
          content: 'Recovered message',
          timestamp: sampleSession.lastActivityAt,
          tool_calls: [],
        },
      ],
    } satisfies HerdrTranscriptResponse)

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Recovered message')).toBeInTheDocument()
  })

  it('clears active session and re-opens sidebar drawer on mobile back tap', async () => {
    const user = userEvent.setup()
    mocks.isMobile = true
    mocks.invoke.mockResolvedValue({
      sessionId: sampleSession.sessionId,
      cwd: sampleSession.cwd,
      lastActivityAt: 0,
      transcriptFound: false,
      messages: [],
    } satisfies HerdrTranscriptResponse)

    render(<HerdrTranscriptView session={sampleSession} />)
    await user.click(
      screen.getByRole('button', { name: 'Back from herdr transcript' })
    )

    expect(useHerdrStore.getState().activeHerdrSession).toBeNull()
    expect(useUIStore.getState().leftSidebarVisible).toBe(true)
  })
})
