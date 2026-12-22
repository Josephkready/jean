import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@/test/test-utils'
import { NewSessionModeModal } from './NewSessionModeModal'
import { useUIStore } from '@/store/ui-store'

const mocks = vi.hoisted(() => ({
  preferences: {} as Record<string, unknown>,
  claude: vi.fn(),
  codex: vi.fn(),
  notInstalled: () => ({ data: undefined, isLoading: false }),
}))

vi.mock('@/services/preferences', () => ({
  usePreferences: () => ({ data: mocks.preferences }),
}))
vi.mock('@/services/chat', () => ({
  useCreateSession: () => ({ mutate: vi.fn() }),
}))
vi.mock('@/services/claude-cli', () => ({ useClaudeCliStatus: mocks.claude }))
vi.mock('@/services/codex-cli', () => ({ useCodexCliStatus: mocks.codex }))
vi.mock('@/services/opencode-cli', () => ({
  useOpencodeCliStatus: mocks.notInstalled,
}))
vi.mock('@/services/cursor-cli', () => ({
  useCursorCliStatus: mocks.notInstalled,
}))
vi.mock('@/services/pi-cli', () => ({ usePiCliStatus: mocks.notInstalled }))
vi.mock('@/services/commandcode-cli', () => ({
  useCommandCodeCliStatus: mocks.notInstalled,
}))
vi.mock('@/services/grok-cli', () => ({ useGrokCliStatus: mocks.notInstalled }))
vi.mock('@/services/kimi-cli', () => ({ useKimiCliStatus: mocks.notInstalled }))
vi.mock('@/services/devin-cli', () => ({
  useDevinCliStatus: mocks.notInstalled,
}))
vi.mock('@/services/antigravity-cli', () => ({
  useAntigravityCliStatus: mocks.notInstalled,
}))
vi.mock('@/services/muse-cli', () => ({ useMuseCliStatus: mocks.notInstalled }))
vi.mock('./NativeCliSessionsModal', () => ({
  NativeCliSessionsModal: () => null,
}))

function setup(activeBackends: string[]) {
  mocks.preferences = {
    default_backend: 'claude',
    magic_models_auto_initialized: true,
    active_backends: activeBackends,
  }
  mocks.claude.mockReturnValue({
    data: { installed: true, path: '/usr/bin/claude' },
    isLoading: false,
  })
  mocks.codex.mockReturnValue({
    data: { installed: true, path: '/usr/bin/codex' },
    isLoading: false,
  })
  useUIStore.setState({
    newSessionModeTarget: {
      worktreeId: 'wt-1',
      worktreePath: '/tmp/wt-1',
      intent: 'picker',
      origin: 'canvas',
    },
  } as never)
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(async () => {
  cleanup()
  useUIStore.setState({ newSessionModeTarget: null } as never)
  await new Promise(resolve => setTimeout(resolve, 0))
})

describe('NewSessionModeModal active backends', () => {
  it('hides and does not probe an installed backend that is not active', () => {
    setup(['claude'])
    render(<NewSessionModeModal />)

    expect(screen.queryByText(/codex/i)).toBeNull()
    expect(mocks.codex).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false })
    )
    expect(mocks.claude).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true })
    )
  })

  it('shows and probes the backend when it is active', () => {
    setup(['claude', 'codex'])
    render(<NewSessionModeModal />)

    expect(screen.getAllByText(/codex/i).length).toBeGreaterThan(0)
    expect(mocks.codex).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true })
    )
  })
})
