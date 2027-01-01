import { useCallback, useEffect, useMemo } from 'react'
import { RefreshCw, Terminal } from '@/components/icons/reicon'
import { cn } from '@/lib/utils'
import { useIsMobile } from '@/hooks/use-mobile'
import { useHerdrSessions } from '@/services/herdr'
import { useHerdrStore } from '@/store/herdr-store'
import { useChatStore } from '@/store/chat-store'
import { useProjectsStore } from '@/store/projects-store'
import { useUIStore } from '@/store/ui-store'
import type { HerdrSession } from '@/types/herdr'
import { DisclosureChevron } from '../DisclosureChevron'
import { formatRecentActivity } from '../recent-activity'
import {
  SECTION_HEADER_CLASS,
  SECTION_LABEL_CLASS,
  SECTION_TOGGLE_CLASS,
} from '../section-header'
import {
  formatHerdrCwd,
  getHerdrStatusStyle,
  groupHerdrSessionsByWorkspace,
} from './herdr-utils'

/**
 * Self-contained sidebar section for herdr Claude sessions.
 *
 * Kept isolated from ProjectTree/WorktreeItem so sidebar changes stay
 * merge-friendly. Renders nothing (and no errors) when herdr is not installed.
 */
export function HerdrSessionsSection() {
  const { data, isFetching, refetch } = useHerdrSessions()
  const isMobile = useIsMobile()
  const activeSessionId = useHerdrStore(
    state => state.activeHerdrSession?.sessionId ?? null
  )
  const collapsed = useProjectsStore(
    state => state.sidebarSectionCollapsed.herdr ?? false
  )

  const sessions = data?.sessions ?? []
  const installed = data?.installed ?? false
  const available = data?.available ?? false

  useEffect(() => {
    if (sessions.length > 0) {
      useHerdrStore.getState().syncActiveHerdrSession(sessions)
    }
  }, [sessions])

  const workspaceGroups = useMemo(
    () => groupHerdrSessionsByWorkspace(sessions),
    [sessions]
  )

  const handleOpen = useCallback(
    (session: HerdrSession) => {
      useChatStore.getState().clearActiveWorktree()
      useProjectsStore.getState().selectProject(null)
      useHerdrStore.getState().openHerdrSession(session)
      if (isMobile) {
        useUIStore.getState().setLeftSidebarVisible(false)
      }
    },
    [isMobile]
  )

  // Hide completely when herdr is not installed, or when herdr isn't running
  // and there are no retained closed sessions to display.
  if (!installed || (!available && sessions.length === 0)) {
    return null
  }

  const expanded = !collapsed

  return (
    <section
      aria-label="Herdr sessions"
      data-testid="herdr-sessions-section"
      className="py-1"
    >
      <div className={SECTION_HEADER_CLASS}>
        <span className={cn(SECTION_LABEL_CLASS, 'flex items-center gap-1.5')}>
          <Terminal className="size-3" />
          Herdr
          {sessions.length > 0 && (
            <span className="font-normal tabular-nums text-muted-foreground/70">
              {sessions.length}
            </span>
          )}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            className={SECTION_TOGGLE_CLASS}
            onClick={() => void refetch()}
            aria-label="Refresh herdr sessions"
            title="Refresh herdr sessions"
          >
            <RefreshCw className={cn('size-3', isFetching && 'animate-spin')} />
          </button>
          <button
            type="button"
            className={SECTION_TOGGLE_CLASS}
            onClick={() =>
              useProjectsStore
                .getState()
                .setSidebarSectionCollapsed('herdr', !collapsed)
            }
            aria-label={
              expanded ? 'Hide herdr sessions' : 'Show herdr sessions'
            }
            aria-expanded={expanded}
          >
            <DisclosureChevron open={expanded} />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="flex flex-col gap-1.5 px-2 pb-1">
          {workspaceGroups.length === 0 ? (
            <p className="px-2 py-1 text-2xs text-muted-foreground">
              No recent Claude sessions in herdr
            </p>
          ) : (
            workspaceGroups.map(group => (
              <div
                key={group.key}
                data-testid={`herdr-workspace-${group.key}`}
              >
                <div
                  className="px-1.5 pb-0.5 pt-1 text-2xs font-medium text-muted-foreground/70"
                  title={group.sessions[0]?.cwd}
                >
                  {group.label}
                </div>
                <ul className="flex flex-col gap-px">
                  {group.sessions.map(session => {
                    const statusStyle = getHerdrStatusStyle(
                      session.status,
                      session.isLive
                    )
                    const isSelected = activeSessionId === session.sessionId
                    const shortCwd = formatHerdrCwd(session.cwd)
                    const ageLabel =
                      session.lastActivityAt > 0
                        ? formatRecentActivity(session.lastActivityAt)
                        : ''

                    return (
                      <li key={session.sessionId}>
                        <button
                          type="button"
                          onClick={() => handleOpen(session)}
                          data-testid={`herdr-session-row-${session.sessionId}`}
                          aria-current={isSelected ? 'page' : undefined}
                          title={`${session.title}\n${session.cwd}\nPane ${session.paneId || 'closed'} · ${statusStyle.label}`}
                          className={cn(
                            'flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                            isSelected && 'bg-muted',
                            !session.isLive && 'opacity-75'
                          )}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={cn(
                                'size-1.5 shrink-0 rounded-full',
                                statusStyle.dotClass
                              )}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                              {session.title}
                            </span>
                            {ageLabel && (
                              <span className="shrink-0 text-2xs tabular-nums text-muted-foreground/70">
                                {ageLabel}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 pl-3 min-w-0">
                            <span
                              className={cn(
                                'shrink-0 rounded px-1 py-px text-[10px] font-medium leading-tight',
                                statusStyle.badgeClass
                              )}
                            >
                              {statusStyle.label}
                            </span>
                            <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground/80">
                              {shortCwd}
                            </span>
                          </div>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  )
}
