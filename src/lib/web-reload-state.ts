/**
 * The session open when the page was last hidden or reloaded. Web access
 * reopens it on the next start so the user lands back in their chat.
 *
 * Kept in localStorage: iOS clears sessionStorage when it kills a backgrounded
 * home-screen app, and a PWA relaunch must still restore the chat (issue #75).
 */
const STORAGE_KEY = 'jean:web-reload-state'
export const WEB_RELOAD_STATE_MAX_AGE_MS = 12 * 60 * 60 * 1000

export interface WebReloadState {
  projectId: string
  modalWorktreeId: string
  modalWorktreePath: string
  activeSessionId: string
}

interface StoredWebReloadState extends WebReloadState {
  savedAt: number
}

export function clearWebReloadState(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Storage can be unavailable in restricted browser contexts.
  }
}

export function saveWebReloadState(state: WebReloadState): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...state, savedAt: Date.now() })
    )
  } catch {
    // Recovery state is best-effort and must never block the reload.
  }
}

export function peekWebReloadState(): WebReloadState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const stored = JSON.parse(raw) as Partial<StoredWebReloadState>
    const {
      projectId,
      modalWorktreeId,
      modalWorktreePath,
      activeSessionId,
      savedAt,
    } = stored
    if (
      typeof projectId !== 'string' ||
      typeof modalWorktreeId !== 'string' ||
      typeof modalWorktreePath !== 'string' ||
      typeof activeSessionId !== 'string' ||
      typeof savedAt !== 'number' ||
      Date.now() - savedAt > WEB_RELOAD_STATE_MAX_AGE_MS
    ) {
      clearWebReloadState()
      return null
    }

    return {
      projectId,
      modalWorktreeId,
      modalWorktreePath,
      activeSessionId,
    }
  } catch {
    clearWebReloadState()
    return null
  }
}

export function consumeWebReloadState(
  projectId: string
): WebReloadState | null {
  const state = peekWebReloadState()
  if (!state || state.projectId !== projectId) return null
  clearWebReloadState()
  return state
}
