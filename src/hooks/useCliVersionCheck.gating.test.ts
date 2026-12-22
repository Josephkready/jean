import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useCliVersionCheck } from './useCliVersionCheck'

const mocks = vi.hoisted(() => ({
  native: false,
  backend: false,
  calls: [] as { name: string; options: { enabled?: boolean } }[],
  invalidateQueries: vi.fn(),
}))

function hookMock(name: string) {
  return (options: { enabled?: boolean }) => {
    mocks.calls.push({ name, options })
    return { data: undefined, isLoading: false }
  }
}

vi.mock('@/lib/environment', () => ({
  isNativeApp: () => mocks.native,
  hasBackend: () => mocks.backend,
  updateTargetLabel: () => 'test',
}))
vi.mock('@/services/preferences', () => ({
  usePreferences: () => ({ data: undefined, isLoading: false }),
}))
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
}))
vi.mock('@/lib/transport', () => ({ invoke: vi.fn() }))
vi.mock('@/services/claude-cli', () => ({
  useClaudeCliStatus: hookMock('useClaudeCliStatus'),
  useAvailableCliVersions: hookMock('useAvailableCliVersions'),
  useClaudePathDetection: hookMock('useClaudePathDetection'),
  claudeCliQueryKeys: { all: ['claude-cli'] },
}))
vi.mock('@/services/gh-cli', () => ({
  useGhCliStatus: hookMock('useGhCliStatus'),
  useAvailableGhVersions: hookMock('useAvailableGhVersions'),
  useGhPathDetection: hookMock('useGhPathDetection'),
  ghCliQueryKeys: { all: ['gh-cli'] },
}))
vi.mock('@/services/codex-cli', () => ({
  useCodexCliStatus: hookMock('useCodexCliStatus'),
  useAvailableCodexVersions: hookMock('useAvailableCodexVersions'),
  useCodexPathDetection: hookMock('useCodexPathDetection'),
  codexCliQueryKeys: { all: ['codex-cli'] },
}))
vi.mock('@/services/opencode-cli', () => ({
  useOpencodeCliStatus: hookMock('useOpencodeCliStatus'),
  useAvailableOpencodeVersions: hookMock('useAvailableOpencodeVersions'),
  useOpencodePathDetection: hookMock('useOpencodePathDetection'),
  opencodeCliQueryKeys: { all: ['opencode-cli'] },
}))
vi.mock('@/services/pi-cli', () => ({
  usePiCliStatus: hookMock('usePiCliStatus'),
  useAvailablePiVersions: hookMock('useAvailablePiVersions'),
  usePiPathDetection: hookMock('usePiPathDetection'),
  piCliQueryKeys: { all: ['pi-cli'] },
}))
vi.mock('@/services/coderabbit-cli', () => ({
  useCodeRabbitCliStatus: hookMock('useCodeRabbitCliStatus'),
  useAvailableCodeRabbitVersions: hookMock('useAvailableCodeRabbitVersions'),
  useCodeRabbitPathDetection: hookMock('useCodeRabbitPathDetection'),
  coderabbitCliQueryKeys: { all: ['coderabbit-cli'] },
}))
vi.mock('@/services/commandcode-cli', () => ({
  useCommandCodeCliStatus: hookMock('useCommandCodeCliStatus'),
  useAvailableCommandCodeVersions: hookMock('useAvailableCommandCodeVersions'),
  commandcodeCliQueryKeys: { all: ['commandcode-cli'] },
}))
vi.mock('@/services/grok-cli', () => ({
  useGrokCliStatus: hookMock('useGrokCliStatus'),
  useAvailableGrokVersions: hookMock('useAvailableGrokVersions'),
  useGrokPathDetection: hookMock('useGrokPathDetection'),
  grokCliQueryKeys: { all: ['grok-cli'] },
}))
vi.mock('@/services/devin-cli', () => ({
  useDevinCliStatus: hookMock('useDevinCliStatus'),
  useAvailableDevinVersions: hookMock('useAvailableDevinVersions'),
  useDevinPathDetection: hookMock('useDevinPathDetection'),
  devinCliQueryKeys: { all: ['devin-cli'] },
}))

beforeEach(() => {
  vi.useFakeTimers()
  mocks.calls = []
  mocks.invalidateQueries.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useCliVersionCheck gating', () => {
  it('does not probe CLIs or poll in web access', () => {
    mocks.native = false
    mocks.backend = false
    const { unmount } = renderHook(() => useCliVersionCheck())
    vi.advanceTimersByTime(60 * 60 * 1000)

    expect(mocks.calls.length).toBeGreaterThan(0)
    expect(mocks.calls.every(c => c.options.enabled === false)).toBe(true)
    expect(mocks.invalidateQueries).not.toHaveBeenCalled()
    unmount()
  })

  it('probes CLIs and polls hourly on the native desktop app', () => {
    mocks.native = true
    mocks.backend = true
    const { unmount } = renderHook(() => useCliVersionCheck())
    vi.advanceTimersByTime(60 * 60 * 1000)

    expect(mocks.calls.some(c => c.options.enabled === true)).toBe(true)
    expect(mocks.invalidateQueries).toHaveBeenCalled()
    unmount()
  })
})
