import { memo, useCallback, useEffect, useRef } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Clock,
  Folder,
  Loader2,
  Lock,
  RefreshCw,
  Terminal,
} from '@/components/icons/reicon'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useIsMobile } from '@/hooks/use-mobile'
import { useHerdrSessions, useHerdrTranscript } from '@/services/herdr'
import { useHerdrStore } from '@/store/herdr-store'
import { useUIStore } from '@/store/ui-store'
import type { HerdrSession } from '@/types/herdr'
import { formatRecentActivity } from '@/components/projects/recent-activity'
import {
  formatHerdrCwd,
  getHerdrStatusStyle,
} from '@/components/projects/herdr/herdr-utils'
import { MessageList } from './MessageList'

interface HerdrTranscriptViewProps {
  session: HerdrSession
}

const NEAR_BOTTOM_PX = 80

const noop = () => undefined
const noopAsync = async () => undefined
const alwaysFalse = () => false
const alwaysTrue = () => true
const alwaysUndefined = () => undefined

/**
 * Read-only transcript view for a herdr Claude session.
 *
 * Reuses Jean's normal MessageList renderer so user turns, assistant markdown,
 * thinking blocks, and tool calls look identical to native Jean chats across
 * desktop, web access, and mobile.
 */
export const HerdrTranscriptView = memo(function HerdrTranscriptView({
  session,
}: HerdrTranscriptViewProps) {
  const isMobile = useIsMobile()
  const scrollRef = useRef<HTMLDivElement>(null)
  const { data, isLoading, isFetching, isError, error, refetch } =
    useHerdrTranscript(session)

  // The sidebar unmounts when the mobile drawer closes, so keep the open
  // session's status and activity fresh from here too.
  const { data: sessionList } = useHerdrSessions()
  useEffect(() => {
    if (sessionList?.sessions?.length) {
      useHerdrStore.getState().syncActiveHerdrSession(sessionList.sessions)
    }
  }, [sessionList])

  const messages = data?.messages ?? []
  const transcriptFound = data?.transcriptFound ?? false
  const effectiveLastActivity = Math.max(
    session.lastActivityAt,
    data?.lastActivityAt ?? 0
  )
  const statusStyle = getHerdrStatusStyle(session.status, session.isLive)
  const shortCwd = formatHerdrCwd(session.cwd)

  // Jump to the bottom on first load of a session. Later updates follow only
  // if the reader is still near the bottom.
  const scrolledSessionRef = useRef<string | null>(null)
  const nearBottomRef = useRef(true)
  const loadedMessages = data?.messages
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !loadedMessages?.length) return
    const firstLoad = scrolledSessionRef.current !== session.sessionId
    if (!firstLoad && !nearBottomRef.current) return
    scrolledSessionRef.current = session.sessionId
    nearBottomRef.current = true
    el.scrollTop = el.scrollHeight
  }, [session.sessionId, loadedMessages])

  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    nearBottomRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
  }, [])

  const handleBack = useCallback(() => {
    useHerdrStore.getState().clearActiveHerdrSession()
    if (isMobile) {
      useUIStore.getState().setLeftSidebarVisible(true)
    }
  }, [isMobile])

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col bg-background"
      data-testid="herdr-transcript-view"
    >
      {/* Header */}
      <header className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-background/95 px-3 py-2 backdrop-blur-sm">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={handleBack}
          aria-label="Back from herdr transcript"
          className="shrink-0"
        >
          <ArrowLeft className="size-4" />
        </Button>

        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2 min-w-0">
            <Terminal className="size-3.5 shrink-0 text-muted-foreground" />
            <h1 className="min-w-0 truncate text-sm font-semibold text-foreground">
              {session.title}
            </h1>
            <span
              className={cn(
                'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                statusStyle.badgeClass
              )}
            >
              <span
                className={cn('size-1.5 rounded-full', statusStyle.dotClass)}
                aria-hidden="true"
              />
              {statusStyle.label}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 truncate font-mono text-[11px]">
              <Folder className="size-3 shrink-0" />
              <span className="truncate" title={session.cwd}>
                {shortCwd}
              </span>
            </span>
            {session.workspaceName && (
              <span className="shrink-0 text-[11px]">
                {session.workspaceName}
              </span>
            )}
            {effectiveLastActivity > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums">
                <Clock className="size-3" />
                {formatRecentActivity(effectiveLastActivity)}
              </span>
            )}
          </div>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => void refetch()}
          disabled={isFetching}
          aria-label="Refresh transcript"
          title="Refresh transcript"
          className="shrink-0"
        >
          <RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />
        </Button>
      </header>

      {/* Transcript messages */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        data-testid="herdr-transcript-scroll"
        className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-4 sm:px-6"
      >
        <div className="mx-auto flex w-full max-w-4xl flex-col">
          {data?.truncated && (
            <p className="pb-3 text-center text-xs text-muted-foreground">
              Older messages are not shown
            </p>
          )}
          {isLoading ? (
            <div
              className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground"
              role="status"
            >
              <Loader2 className="size-4 animate-spin" />
              <span>Loading transcript…</span>
            </div>
          ) : isError && !data ? (
            <div
              role="alert"
              className="flex flex-col items-center justify-center gap-2 py-12 text-center"
            >
              <AlertTriangle className="size-5 text-destructive" />
              <p className="text-sm font-medium text-foreground">
                Unable to load herdr transcript
              </p>
              <p className="max-w-md text-xs text-muted-foreground">
                {error instanceof Error ? error.message : String(error)}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void refetch()}
              >
                Retry
              </Button>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 py-12 text-center text-muted-foreground">
              <Terminal className="size-5 opacity-60" />
              <p className="text-sm font-medium text-foreground">
                {transcriptFound
                  ? 'Transcript has no chat messages yet'
                  : 'No transcript file found yet'}
              </p>
              <p className="max-w-md text-xs">
                Claude writes transcripts after the first turn in{' '}
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
                  {shortCwd}
                </code>
                .
              </p>
            </div>
          ) : (
            <MessageList
              messages={messages}
              totalMessages={messages.length}
              lastPlanMessageIndex={-1}
              sessionId={session.sessionId}
              worktreePath={session.cwd}
              worktreeId={null}
              approveShortcut=""
              isSending={false}
              onPlanApproval={noop}
              onQuestionAnswer={noop}
              onQuestionSkip={noop}
              onFileClick={noop}
              onFixFinding={noopAsync}
              onFixAllFindings={noopAsync}
              isQuestionAnswered={alwaysTrue}
              getSubmittedAnswers={alwaysUndefined}
              areQuestionsSkipped={alwaysFalse}
              isFindingFixed={alwaysFalse}
              hideApproveButtons
              readOnly
            />
          )}
        </div>
      </div>

      {/* Read-only footer notice */}
      <footer
        className="flex shrink-0 items-center justify-between gap-2 border-t border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-6"
        data-testid="herdr-readonly-banner"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Lock className="size-3.5 shrink-0" />
          <span className="truncate">
            Read-only herdr transcript
            {session.isLive
              ? session.paneId
                ? ` · live in pane ${session.paneId}`
                : ' · live'
              : ' · pane closed'}
          </span>
        </div>
        <span className="hidden shrink-0 font-mono text-[11px] opacity-70 sm:inline">
          {session.sessionId.slice(0, 8)}
        </span>
      </footer>
    </div>
  )
})
