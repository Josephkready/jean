import type { HerdrSession } from '@/types/herdr'

export interface HerdrWorkspaceGroup {
  /** Workspace ID for named workspaces, otherwise the working directory */
  key: string
  label: string
  sessions: HerdrSession[]
  latestActivityAt: number
}

export interface HerdrStatusStyle {
  label: string
  dotClass: string
  badgeClass: string
}

/**
 * Group herdr sessions by named workspace, or by working directory when the
 * workspace has no name (herdr's `agent list` reports none). Sessions and
 * groups are ordered newest-first by last activity.
 */
export function groupHerdrSessionsByWorkspace(
  sessions: HerdrSession[]
): HerdrWorkspaceGroup[] {
  const byKey = new Map<string, HerdrWorkspaceGroup>()

  for (const session of sessions) {
    const name = session.workspaceName?.trim()
    const cwd = session.cwd.replace(/\/+$/, '') || session.cwd
    const key = name ? session.workspaceId || 'default' : cwd
    const label = name || cwd.split('/').pop() || cwd
    const existing = byKey.get(key)
    if (existing) {
      existing.sessions.push(session)
      if (session.lastActivityAt > existing.latestActivityAt) {
        existing.latestActivityAt = session.lastActivityAt
      }
    } else {
      byKey.set(key, {
        key,
        label,
        sessions: [session],
        latestActivityAt: session.lastActivityAt,
      })
    }
  }

  const groups = [...byKey.values()]
  for (const group of groups) {
    group.sessions.sort((a, b) => {
      if (b.lastActivityAt !== a.lastActivityAt) {
        return b.lastActivityAt - a.lastActivityAt
      }
      if (a.isLive !== b.isLive) {
        return a.isLive ? -1 : 1
      }
      return a.title.localeCompare(b.title)
    })
  }

  groups.sort((a, b) => {
    if (b.latestActivityAt !== a.latestActivityAt) {
      return b.latestActivityAt - a.latestActivityAt
    }
    return a.label.localeCompare(b.label)
  })

  return groups
}

/** Shorten home directory prefixes (`/home/<user>` or `/Users/<user>`) to `~`. */
export function formatHerdrCwd(cwd: string): string {
  const normalized = cwd.replace(/\/+$/, '')
  const unixHomeMatch = normalized.match(/^\/(?:home|Users)\/[^/]+(\/.*)?$/)
  if (unixHomeMatch) {
    return unixHomeMatch[1] ? `~${unixHomeMatch[1]}` : '~'
  }
  return normalized || cwd
}

export function getHerdrStatusStyle(
  status: string,
  isLive: boolean
): HerdrStatusStyle {
  const normalized = (isLive ? status : 'closed').toLowerCase()
  switch (normalized) {
    case 'working':
      return {
        label: 'working',
        dotClass: 'bg-sky-500 animate-pulse',
        badgeClass: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
      }
    case 'blocked':
      return {
        label: 'blocked',
        dotClass: 'bg-amber-500',
        badgeClass: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
      }
    case 'idle':
      return {
        label: 'idle',
        dotClass: 'bg-emerald-500',
        badgeClass: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
      }
    case 'done':
      return {
        label: 'done',
        dotClass: 'bg-muted-foreground/60',
        badgeClass: 'bg-muted text-muted-foreground',
      }
    case 'closed':
      return {
        label: 'closed',
        dotClass: 'bg-muted-foreground/40',
        badgeClass: 'bg-muted/70 text-muted-foreground',
      }
    default:
      return {
        label: normalized || 'unknown',
        dotClass: 'bg-muted-foreground/50',
        badgeClass: 'bg-muted text-muted-foreground',
      }
  }
}
