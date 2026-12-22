import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useInstalledBackends } from './useInstalledBackends'

const { sent } = vi.hoisted(() => ({ sent: [] as string[] }))
vi.mock('@/lib/environment', () => ({
  hasBackend: () => true,
  hasBackendTransport: () => true,
}))
vi.mock('@/lib/transport', () => ({
  invokeForOptionalServer: async (_serverId: string, command: string) => {
    sent.push(command)
    return { installed: true }
  },
  invoke: vi.fn(),
  listen: vi.fn(),
  useWsConnectionStatus: () => true,
}))
vi.mock('@/services/preferences', () => ({
  usePreferences: () => ({
    data: { magic_models_auto_initialized: true, default_backend: 'claude' },
    isLoading: false,
  }),
}))

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    {children}
  </QueryClientProvider>
)

describe('useInstalledBackends with hidden backends', () => {
  beforeEach(() => {
    sent.length = 0
  })

  it('starts no CLI on the server for a hidden backend', async () => {
    const { result } = renderHook(() => useInstalledBackends(), { wrapper })
    await waitFor(() =>
      expect(result.current.installedBackends).toEqual([
        'claude',
        'codex',
        'antigravity',
      ])
    )
    expect(sent.sort()).toEqual([
      'check_antigravity_cli_installed',
      'check_claude_cli_installed',
      'check_codex_cli_installed',
    ])
  })

  it('keeps the backend of an open session usable (sending needs it)', async () => {
    const { result } = renderHook(
      () => useInstalledBackends({ include: 'grok' }),
      { wrapper }
    )
    await waitFor(() =>
      expect(result.current.installedBackends).toContain('grok')
    )
  })
})
