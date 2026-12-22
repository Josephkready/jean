import { isBaseSession, type Worktree } from '@/types/projects'

/**
 * The worktree whose chat a space (project) opens: the one used last, else the
 * project's own checkout. Undefined while the worktree list has neither.
 */
export function resolveSpaceWorktree(
  worktrees: readonly Worktree[],
  lastOpenedWorktreeId: string | undefined
): Worktree | undefined {
  return (
    worktrees.find(worktree => worktree.id === lastOpenedWorktreeId) ??
    worktrees.find(isBaseSession)
  )
}
