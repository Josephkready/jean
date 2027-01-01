import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen, within } from '@/test/test-utils'
import { HerdrSessionsSection } from './HerdrSessionsSection'
import { formatHerdrCwd, groupHerdrSessionsByWorkspace } from './herdr-utils'
import { useHerdrStore } from '@/store/herdr-store'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'
import type { HerdrSession, HerdrSessionsResponse } from '@/types/herdr'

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

const nowSec = Math.floor(Date.now() / 1000)

const inventedSessions: HerdrSession[] = [
  {
    sessionId: '11111111-1111-4111-8111-111111111111',
    paneId: 'w1:p2',
    workspaceId: 'w1',
    workspaceName: 'Backend',
    title: 'Refactor webhook retry logic',
    agent: 'claude',
    status: 'idle',
    cwd: '/home/dev/repos/billing-api',
    isLive: true,
    lastActivityAt: nowSec - 600,
    closedAt: null,
  },
  {
    sessionId: '22222222-2222-4222-8222-222222222222',
    paneId: 'w2:p4',
    workspaceId: 'w2',
    workspaceName: 'Frontend',
    title: 'Fix mobile sidebar swipe',
    agent: 'claude',
    status: 'working',
    cwd: '/home/dev/repos/web-client',
    isLive: true,
    lastActivityAt: nowSec - 120,
    closedAt: null,
  },
  {
    sessionId: '33333333-3333-4333-8333-333333333333',
    paneId: 'w1:p5',
    workspaceId: 'w1',
    workspaceName: 'Backend',
    title: 'Audit SQL migrations',
    agent: 'claude',
    status: 'closed',
    cwd: '/home/dev/repos/billing-api',
    isLive: false,
    lastActivityAt: nowSec - 3600,
    closedAt: nowSec - 3500,
  },
]

describe('herdr-utils', () => {
  it('groups sessions by workspace and orders both workspaces and rows newest-first', () => {
    const groups = groupHerdrSessionsByWorkspace(inventedSessions)
    expect(groups.map(g => g.workspaceId)).toEqual(['w2', 'w1'])
    expect(groups[0]?.label).toBe('Frontend')
    expect(groups[1]?.label).toBe('Backend')
    expect(groups[1]?.sessions.map(s => s.sessionId)).toEqual([
      '11111111-1111-4111-8111-111111111111',
      '33333333-3333-4333-8333-333333333333',
    ])
  })

  it('shortens home directory prefixes to tilde', () => {
    expect(formatHerdrCwd('/home/dev/repos/web-client')).toBe(
      '~/repos/web-client'
    )
    expect(formatHerdrCwd('/Users/alice/code')).toBe('~/code')
    expect(formatHerdrCwd('/tmp/demo-app/')).toBe('/tmp/demo-app')
  })
})

describe('HerdrSessionsSection', () => {
  beforeEach(() => {
    mocks.isMobile = false
    mocks.invoke.mockReset()
    useHerdrStore.setState({ activeHerdrSession: null })
    useProjectsStore.setState({
      selectedProjectId: 'proj-1',
      sidebarSectionCollapsed: {},
    })
    useChatStore.setState({
      activeWorktreeId: 'wt-1',
      activeWorktreePath: '/tmp/wt-1',
    })
    useUIStore.setState({ leftSidebarVisible: true })
  })

  it('renders nothing and no errors when herdr is not installed', async () => {
    const response: HerdrSessionsResponse = {
      installed: false,
      available: false,
      sessions: [],
    }
    mocks.invoke.mockResolvedValue(response)

    const { container } = render(<HerdrSessionsSection />)
    // Wait for query to settle
    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith('list_herdr_sessions')
    })

    expect(
      screen.queryByTestId('herdr-sessions-section')
    ).not.toBeInTheDocument()
    expect(container.textContent).toBe('')
  })

  it('renders grouped workspace sessions with title, status, cwd, and recency', async () => {
    const response: HerdrSessionsResponse = {
      installed: true,
      available: true,
      sessions: inventedSessions,
    }
    mocks.invoke.mockResolvedValue(response)

    render(<HerdrSessionsSection />)

    const section = await screen.findByTestId('herdr-sessions-section')
    expect(section).toBeInTheDocument()
    expect(within(section).getByText('Frontend')).toBeInTheDocument()
    expect(within(section).getByText('Backend')).toBeInTheDocument()

    const workingRow = screen.getByTestId(
      'herdr-session-row-22222222-2222-4222-8222-222222222222'
    )
    expect(workingRow).toHaveTextContent('Fix mobile sidebar swipe')
    expect(workingRow).toHaveTextContent('working')
    expect(workingRow).toHaveTextContent('~/repos/web-client')
    expect(workingRow).toHaveTextContent('2m')

    const closedRow = screen.getByTestId(
      'herdr-session-row-33333333-3333-4333-8333-333333333333'
    )
    expect(closedRow).toHaveTextContent('Audit SQL migrations')
    expect(closedRow).toHaveTextContent('closed')
  })

  it('opens a session in HerdrTranscriptView and closes mobile drawer on mobile', async () => {
    const user = userEvent.setup()
    mocks.isMobile = true
    mocks.invoke.mockResolvedValue({
      installed: true,
      available: true,
      sessions: inventedSessions,
    } satisfies HerdrSessionsResponse)

    render(<HerdrSessionsSection />)
    const row = await screen.findByTestId(
      'herdr-session-row-22222222-2222-4222-8222-222222222222'
    )
    await user.click(row)

    expect(useHerdrStore.getState().activeHerdrSession?.sessionId).toBe(
      '22222222-2222-4222-8222-222222222222'
    )
    expect(useChatStore.getState().activeWorktreePath).toBeNull()
    expect(useProjectsStore.getState().selectedProjectId).toBeNull()
    expect(useUIStore.getState().leftSidebarVisible).toBe(false)
  })

  it('collapses and expands the Herdr section', async () => {
    const user = userEvent.setup()
    mocks.invoke.mockResolvedValue({
      installed: true,
      available: true,
      sessions: inventedSessions,
    } satisfies HerdrSessionsResponse)

    render(<HerdrSessionsSection />)
    await screen.findByText('Fix mobile sidebar swipe')

    await user.click(
      screen.getByRole('button', { name: 'Hide herdr sessions' })
    )
    expect(
      screen.queryByText('Fix mobile sidebar swipe')
    ).not.toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Show herdr sessions' })
    )
    expect(screen.getByText('Fix mobile sidebar swipe')).toBeInTheDocument()
  })
})
