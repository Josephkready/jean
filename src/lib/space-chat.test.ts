import { describe, expect, it } from 'vitest'
import type { Worktree } from '@/types/projects'
import { resolveSpaceWorktree } from './space-chat'

const worktree = (id: string, session_type: Worktree['session_type']) =>
  ({ id, session_type }) as Worktree

const base = worktree('base', 'base')
const extra = worktree('extra', 'worktree')

describe('resolveSpaceWorktree', () => {
  it('opens the space itself when nothing was opened before', () => {
    expect(resolveSpaceWorktree([extra, base], undefined)).toBe(base)
  })

  it('reopens the worktree used last', () => {
    expect(resolveSpaceWorktree([base, extra], 'extra')).toBe(extra)
  })

  it('falls back to the space when the last worktree was deleted', () => {
    expect(resolveSpaceWorktree([base], 'extra')).toBe(base)
  })

  it('never guesses an extra worktree', () => {
    expect(resolveSpaceWorktree([extra], undefined)).toBeUndefined()
  })
})
