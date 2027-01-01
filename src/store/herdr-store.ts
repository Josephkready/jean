import { create } from 'zustand'
import type { HerdrSession } from '@/types/herdr'

function sameSessionSnapshot(
  a: HerdrSession | null,
  b: HerdrSession | null
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.sessionId === b.sessionId &&
    a.paneId === b.paneId &&
    a.workspaceId === b.workspaceId &&
    a.workspaceName === b.workspaceName &&
    a.title === b.title &&
    a.status === b.status &&
    a.cwd === b.cwd &&
    a.isLive === b.isLive &&
    a.lastActivityAt === b.lastActivityAt &&
    a.closedAt === b.closedAt
  )
}

interface HerdrUIState {
  activeHerdrSession: HerdrSession | null
  openHerdrSession: (session: HerdrSession) => void
  clearActiveHerdrSession: () => void
  syncActiveHerdrSession: (sessions: HerdrSession[]) => void
}

export const useHerdrStore = create<HerdrUIState>(set => ({
  activeHerdrSession: null,

  openHerdrSession: session =>
    set(state => {
      if (sameSessionSnapshot(state.activeHerdrSession, session)) return state
      return { activeHerdrSession: session }
    }),

  clearActiveHerdrSession: () =>
    set(state => {
      if (state.activeHerdrSession === null) return state
      return { activeHerdrSession: null }
    }),

  syncActiveHerdrSession: sessions =>
    set(state => {
      const current = state.activeHerdrSession
      if (!current) return state
      const updated = sessions.find(s => s.sessionId === current.sessionId)
      if (!updated || sameSessionSnapshot(current, updated)) return state
      return { activeHerdrSession: updated }
    }),
}))
