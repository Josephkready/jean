import { useQueryClient } from '@tanstack/react-query'
import type { Project, Worktree } from '@/types/projects'
import {
  useMoveItem,
  useOpenProjectOnGitHub,
  useOpenProjectWorktreesFolder,
  useOpenWorktreeInEditor,
  useOpenWorktreeInFinder,
  useOpenWorktreeInTerminal,
  useRemoveProject,
  projectsQueryKeys,
} from '@/services/projects'
import { usePreferences } from '@/services/preferences'
import { useProjectsStore } from '@/store/projects-store'
import { closeLeftSidebarOnMobile } from '@/store/ui-store'
import { useChatStore } from '@/store/chat-store'

/** Sidebar project actions, computed once per row for both of its menus. */
export function useProjectMenuActions(project: Project) {
  const moveItem = useMoveItem()
  const removeProject = useRemoveProject()
  const openOnGitHub = useOpenProjectOnGitHub()
  const openInFinder = useOpenWorktreeInFinder()
  const openWorktreesFolder = useOpenProjectWorktreesFolder()
  const openInTerminal = useOpenWorktreeInTerminal()
  const openInEditor = useOpenWorktreeInEditor()
  const queryClient = useQueryClient()
  const cachedWorktrees = queryClient.getQueryData<Worktree[]>(
    projectsQueryKeys.worktrees(project.id)
  )
  // Prefer loaded worktrees: project.worktree_count can be stale. The
  // permanent base session does not count: it never blocks project removal.
  const worktreeCount = cachedWorktrees
    ? cachedWorktrees.filter(worktree => worktree.session_type !== 'base')
        .length
    : Math.max(
        0,
        (project.worktree_count ?? 0) - (project.has_base_session ? 1 : 0)
      )
  const { data: preferences } = usePreferences()
  const openProjectSettings = useProjectsStore(
    state => state.openProjectSettings
  )

  return {
    project,
    preferences,
    worktreeCount,
    isNested: project.parent_id !== undefined,
    handleOpenWorktrees: () => {
      closeLeftSidebarOnMobile()
      useChatStore.getState().clearActiveWorktree()
      useProjectsStore.getState().openWorktreesPage(project.id)
    },
    handleOpenSettings: () => openProjectSettings(project.id),
    handleOpenInEditor: () =>
      openInEditor.mutate({
        worktreePath: project.path,
        projectId: project.id,
        editor: preferences?.editor,
      }),
    handleOpenInFinder: () =>
      openInFinder.mutate({
        worktreePath: project.path,
        projectId: project.id,
      }),
    handleOpenInTerminal: () =>
      openInTerminal.mutate({
        worktreePath: project.path,
        projectId: project.id,
        terminal: preferences?.terminal,
      }),
    handleOpenWorktreesFolder: () => openWorktreesFolder.mutate(project.id),
    handleOpenOnGitHub: () => openOnGitHub.mutate(project.id),
    handleMoveToRoot: () =>
      moveItem.mutate({ itemId: project.id, newParentId: undefined }),
    handleRemoveProject: () => removeProject.mutate(project.id),
  }
}

export type ProjectMenuActions = ReturnType<typeof useProjectMenuActions>
