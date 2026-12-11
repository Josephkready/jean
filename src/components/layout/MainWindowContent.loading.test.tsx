/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MainWindowContent } from './MainWindowContent'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'

vi.mock('@/lib/server-connections', () => ({
  useServerConnectionSnapshots: () => new Map(),
  reconnectRemoteServer: vi.fn(),
}))
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
vi.mock('@/services/projects', () => ({
  useProjects: () => ({
    data: [{ id: 'p1', name: 'proj', path: '/srv/proj' }],
  }),
}))
vi.mock('@/components/agents/agents-feature', () => ({
  useShowAgents: () => false,
}))
vi.mock('@/components/agents/AgentNotificationsListener', () => ({
  AgentNotificationsListener: () => null,
}))
vi.mock('@/hooks/useInstalledBackends', () => ({
  useInstalledBackends: () => ({ installedBackends: [], isLoading: false }),
}))
// The view chunk never arrives, so the Suspense fallback stays on screen.
vi.mock(
  '@/components/dashboard/ProjectCanvasView',
  () => new Promise<never>(() => undefined)
)

// Issue #75: a view chunk that is still loading must not put the
// full-screen "Loading Jean..." screen back over the app.
describe('MainWindowContent view chunk loading', () => {
  beforeEach(() => {
    useProjectsStore.setState({ selectedProjectId: 'p1' })
    useChatStore.setState({ activeWorktreeId: null, activeWorktreePath: null })
  })

  it('shows an in-area status, not the full-screen loading screen', () => {
    const { container } = render(<MainWindowContent />)
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
    expect(container.querySelector('.fixed')).toBeNull()
    expect(screen.queryByText(/Loading Jean/i)).toBeNull()
  })
})
