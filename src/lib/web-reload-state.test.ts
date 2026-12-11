import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WEB_RELOAD_STATE_MAX_AGE_MS,
  clearWebReloadState,
  consumeWebReloadState,
  peekWebReloadState,
  saveWebReloadState,
} from './web-reload-state'

const STATE = {
  projectId: 'project-1',
  modalWorktreeId: 'worktree-1',
  modalWorktreePath: '/repo/worktree-1',
  activeSessionId: 'session-1',
}

describe('web reload state', () => {
  // The global test setup stubs localStorage with no-ops; back it with a map.
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.mocked(localStorage.getItem).mockImplementation(
      (k: string) => store.get(k) ?? null
    )
    vi.mocked(localStorage.setItem).mockImplementation((k, v) => {
      store.set(k, String(v))
    })
    vi.mocked(localStorage.removeItem).mockImplementation(k => {
      store.delete(k)
    })
  })
  afterEach(() => vi.useRealTimers())

  it('preserves the open project, modal worktree, and active session', () => {
    saveWebReloadState({
      projectId: 'project-1',
      modalWorktreeId: 'worktree-1',
      modalWorktreePath: '/repo/worktree-1',
      activeSessionId: 'session-1',
    })

    expect(peekWebReloadState()).toEqual({
      projectId: 'project-1',
      modalWorktreeId: 'worktree-1',
      modalWorktreePath: '/repo/worktree-1',
      activeSessionId: 'session-1',
    })
  })

  it('consumes the snapshot only for its project', () => {
    saveWebReloadState({
      projectId: 'project-1',
      modalWorktreeId: 'worktree-1',
      modalWorktreePath: '/repo/worktree-1',
      activeSessionId: 'session-1',
    })

    expect(consumeWebReloadState('project-2')).toBeNull()
    expect(consumeWebReloadState('project-1')?.activeSessionId).toBe(
      'session-1'
    )
    expect(peekWebReloadState()).toBeNull()
  })

  // Issue #75: iOS kills a backgrounded PWA and clears sessionStorage; the
  // relaunch must still reopen the chat the user left hours ago.
  it('survives a PWA relaunch for hours, then expires', () => {
    vi.useFakeTimers()
    saveWebReloadState(STATE)
    vi.advanceTimersByTime(3 * 60 * 60 * 1000)
    expect(peekWebReloadState()).toEqual(STATE)
    vi.advanceTimersByTime(WEB_RELOAD_STATE_MAX_AGE_MS)
    expect(peekWebReloadState()).toBeNull()
  })

  it('forgets the chat once the user closed it', () => {
    saveWebReloadState(STATE)
    clearWebReloadState()
    expect(peekWebReloadState()).toBeNull()
  })
})
