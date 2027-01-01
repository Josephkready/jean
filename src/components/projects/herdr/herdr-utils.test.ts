import { describe, it, expect } from 'vitest'
import type { HerdrSession } from '@/types/herdr'
import {
  formatHerdrCwd,
  getHerdrStatusStyle,
  groupHerdrSessionsByWorkspace,
} from './herdr-utils'

function makeSession(overrides: Partial<HerdrSession>): HerdrSession {
  return {
    sessionId: 's',
    cwd: '/srv/app',
    workspaceId: 'w1',
    workspaceName: 'Workspace',
    title: 'title',
    status: 'idle',
    isLive: true,
    lastActivityAt: 1,
    ...overrides,
  } as HerdrSession
}

describe('formatHerdrCwd', () => {
  it('shortens a /home/<user> prefix to ~', () => {
    expect(formatHerdrCwd('/home/alice/x/')).toBe('~/x')
  })

  it('shortens a /Users/<user> prefix to ~', () => {
    expect(formatHerdrCwd('/Users/bob')).toBe('~')
  })

  it('leaves non-home paths unchanged', () => {
    expect(formatHerdrCwd('/srv/app')).toBe('/srv/app')
  })

  it('returns the root path unchanged', () => {
    expect(formatHerdrCwd('/')).toBe('/')
  })
})

describe('getHerdrStatusStyle', () => {
  it('maps a non-live session to the closed style regardless of status', () => {
    const style = getHerdrStatusStyle('working', false)
    expect(style.label).toBe('closed')
    expect(style.dotClass).toBe('bg-muted-foreground/40')
  })

  it('keeps the reported status label for a live session', () => {
    expect(getHerdrStatusStyle('working', true).label).toBe('working')
  })

  it('falls back to the raw status label for unknown live statuses', () => {
    expect(getHerdrStatusStyle('weird', true).label).toBe('weird')
  })
})

describe('groupHerdrSessionsByWorkspace', () => {
  it('orders workspace groups newest-first by latest activity', () => {
    const groups = groupHerdrSessionsByWorkspace([
      makeSession({ sessionId: 'a', workspaceId: 'A', lastActivityAt: 100 }),
      makeSession({ sessionId: 'b', workspaceId: 'B', lastActivityAt: 200 }),
    ])
    expect(groups.map(g => g.key)).toEqual(['B', 'A'])
    expect(groups[0]?.latestActivityAt).toBe(200)
  })

  it('orders sessions by activity, then live before closed, then title', () => {
    const groups = groupHerdrSessionsByWorkspace([
      makeSession({ sessionId: 'old', title: 'a', lastActivityAt: 50 }),
      makeSession({
        sessionId: 'closed',
        title: 'b',
        lastActivityAt: 100,
        isLive: false,
      }),
      makeSession({ sessionId: 'live', title: 'c', lastActivityAt: 100 }),
    ])
    expect(groups[0]?.sessions.map(s => s.sessionId)).toEqual([
      'live',
      'closed',
      'old',
    ])
  })

  it('sorts by title when activity and liveness tie', () => {
    const groups = groupHerdrSessionsByWorkspace([
      makeSession({ sessionId: 'z', title: 'Zeta', lastActivityAt: 10 }),
      makeSession({ sessionId: 'a', title: 'Alpha', lastActivityAt: 10 }),
    ])
    expect(groups[0]?.sessions.map(s => s.title)).toEqual(['Alpha', 'Zeta'])
  })

  it('groups unnamed workspaces by cwd and labels them with the folder', () => {
    const unnamed = { workspaceName: null }
    const groups = groupHerdrSessionsByWorkspace([
      makeSession({ ...unnamed, workspaceId: 'w1', cwd: '/srv/a/app' }),
      makeSession({ ...unnamed, workspaceId: 'w12', cwd: '/srv/a/app/' }),
      makeSession({ ...unnamed, workspaceId: 'w1', cwd: '/srv/b/app' }),
    ])
    expect(groups.map(g => [g.label, g.sessions.length])).toEqual([
      ['app', 2],
      ['app', 1],
    ])
  })
})
