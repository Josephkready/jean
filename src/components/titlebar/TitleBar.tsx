import type React from 'react'
import { cn } from '@/lib/utils'
import {
  isClientLinux,
  isClientMacOS,
  isIPadOSStandalone,
} from '@/lib/platform'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useUIStore } from '@/store/ui-store'
import { Badge } from '@/components/ui/badge'
import {
  Bug,
  Minimize2,
  PanelLeft,
  PanelRight,
  Settings,
} from '@/components/icons/reicon'
import { Kbd } from '@/components/ui/kbd'
import { usePreferences } from '@/services/preferences'
import { formatShortcutDisplay, DEFAULT_KEYBINDINGS } from '@/types/keybindings'
import { isNativeApp } from '@/lib/environment'
import { UnreadBell } from '@/components/unread/UnreadBell'
import { useIsMobile } from '@/hooks/use-mobile'
import { LinuxWindowControls } from './LinuxWindowControls'
import { useRemoteConnections } from '@/lib/remote-connections'
import { useProjectsStore } from '@/store/projects-store'
import { resolveHeaderServerLabel } from './server-context'
import { ThemeToggle } from './ThemeToggle'
import { UpdatesIndicator } from './UpdatesIndicator'
import {
  TITLEBAR_BREADCRUMB_SLOT_ID,
  TITLEBAR_CENTER_SLOT_ID,
  TITLEBAR_ACTIONS_SLOT_ID,
  TITLEBAR_MOBILE_GIT_SLOT_ID,
  TITLEBAR_PROJECT_MENU_SLOT_ID,
  TITLEBAR_RIGHT_PANEL_SLOT_ID,
  TITLEBAR_THREAD_DETAILS_SLOT_ID,
  titleBarSlotRef,
} from './breadcrumb-slot'

// Dark pill that matches the toast surface (card bg + soft border).
const SERVER_BADGE_CLASS = 'border border-border/60 bg-card text-2xs'

interface TitleBarProps {
  className?: string
  style?: React.CSSProperties
  title?: string
  hideTitle?: boolean
  /** Width (px) of the left rail + sidebar; the center group is centered over the remaining content area */
  contentInset?: number
}

export function TitleBar({
  className,
  style,
  title = 'Jean',
  hideTitle = false,
  contentInset = 0,
}: TitleBarProps) {
  const leftSidebarVisible = useUIStore(state => state.leftSidebarVisible)
  const toggleLeftSidebar = useUIStore(state => state.toggleLeftSidebar)
  const fileBrowserVisible = useUIStore(state => state.fileBrowserVisible)
  const toggleFileBrowser = useUIStore(state => state.toggleFileBrowser)
  const zenMode = useUIStore(state => state.zenMode)
  const toggleZenMode = useUIStore(state => state.toggleZenMode)
  const bugReportOpen = useUIStore(state => state.bugReportOpen)
  const { data: preferences } = usePreferences()
  const isMobile = useIsMobile()
  /** Mobile zen: single header line in the title bar (name + exit). */
  const mobileZen = zenMode && isMobile

  const sidebarShortcut = formatShortcutDisplay(
    (preferences?.keybindings?.toggle_left_sidebar ||
      DEFAULT_KEYBINDINGS.toggle_left_sidebar) as string
  )
  const settingsShortcut = formatShortcutDisplay(
    (preferences?.keybindings?.open_preferences ||
      DEFAULT_KEYBINDINGS.open_preferences) as string
  )
  const fileBrowserShortcut = formatShortcutDisplay(
    (preferences?.keybindings?.toggle_file_browser ||
      DEFAULT_KEYBINDINGS.toggle_file_browser) as string
  )
  const native = isNativeApp()
  const ipadStandalone = !native && isIPadOSStandalone()
  const selectedProjectId = useProjectsStore(state => state.selectedProjectId)
  const remoteConnections = useRemoteConnections()
  const serverLabel = resolveHeaderServerLabel(
    selectedProjectId,
    remoteConnections
  )

  const serverBadge = (
    <Badge
      variant="subtle"
      className={cn(SERVER_BADGE_CLASS, 'shrink-0')}
      aria-label={`Current Jean server: ${serverLabel}`}
    >
      {serverLabel}
    </Badge>
  )

  return (
    <div
      {...(native ? { 'data-tauri-drag-region': true } : {})}
      className={cn(
        // Safe-area top padding lives here, once. Content below the bar uses
        // --titlebar-height (2rem + safe-area-top), never the safe-area var.
        'relative w-full shrink-0 pt-[var(--safe-area-top)]',
        native ? 'z-[60]' : 'z-50',
        className
      )}
      style={style}
    >
      <div
        {...(native ? { 'data-tauri-drag-region': true } : {})}
        className={cn(
          'relative flex h-8 w-full items-center justify-between',
          'bg-transparent md:px-2'
        )}
      >
        {/* Desktop: Jean logo in the left corner (macOS native uses this
          corner for the traffic lights) */}
        {!isMobile && !(native && isClientMacOS) && !ipadStandalone && (
          <div className="pointer-events-none absolute inset-y-0 left-0 flex w-9 items-center justify-center pt-1">
            <img
              src="/logo.png"
              alt="Jean"
              width={18}
              height={18}
              className="size-[18px]"
              draggable={false}
            />
          </div>
        )}
        {/* Left side - Window Controls + Left Actions (hidden in zen mode) */}
        {/* Stop before the centered unread bell: a long title truncates instead
          of running under it */}
        <div
          className="flex min-w-0 max-w-[calc(50%-4rem)] items-center"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          {/* macOS traffic-light inset even when action buttons are hidden */}
          {zenMode && ((native && isClientMacOS) || ipadStandalone) && (
            <div
              className={native && isClientMacOS ? 'pl-[80px]' : 'pl-[76px]'}
              aria-hidden
            />
          )}
          {/* Left Action Buttons */}
          {!zenMode && (
            <div
              className={cn(
                'relative z-10 flex min-w-0 items-center gap-1',
                native && isClientMacOS
                  ? 'mac-titlebar-actions'
                  : ipadStandalone
                    ? 'pl-[76px] pt-1'
                    : isMobile
                      ? 'pl-2 pt-1'
                      : 'pl-9 pt-1' // Start after the 36px logo
              )}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={toggleLeftSidebar}
                    variant="ghost"
                    size="icon-xs"
                    aria-label={
                      leftSidebarVisible
                        ? 'Hide Left Sidebar'
                        : 'Show Left Sidebar'
                    }
                    className="rounded-none text-foreground/70 hover:text-foreground"
                  >
                    {leftSidebarVisible ? (
                      <PanelRight className="size-3.5" />
                    ) : (
                      <PanelLeft className="size-3.5" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {leftSidebarVisible ? 'Hide' : 'Show'} Left Sidebar{' '}
                  <Kbd className="ml-1">{sidebarShortcut}</Kbd>
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={() => useUIStore.getState().togglePreferences()}
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Open Settings"
                    data-testid="titlebar-settings"
                    className="rounded-none text-foreground/70 hover:text-foreground"
                  >
                    <Settings className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  Settings{' '}
                  <Kbd modHint className="ml-1">
                    {settingsShortcut}
                  </Kbd>
                </TooltipContent>
              </Tooltip>
              {/* The project canvas / session view portals its actions menu here */}
              {!isMobile && (
                <div
                  ref={titleBarSlotRef(TITLEBAR_PROJECT_MENU_SLOT_ID)}
                  className="flex shrink-0 items-center"
                />
              )}
              {/* The session header is too narrow on mobile for the sync badge */}
              {isMobile && (
                <div
                  ref={titleBarSlotRef(TITLEBAR_MOBILE_GIT_SLOT_ID)}
                  className="ml-1 flex items-center empty:hidden"
                />
              )}
              {/* The session view portals its project / worktree title here */}
              {!isMobile && (
                <div
                  ref={titleBarSlotRef(TITLEBAR_BREADCRUMB_SLOT_ID)}
                  className="ml-2 flex min-w-0 max-w-[40vw] items-center"
                />
              )}
              {native && !isMobile && (
                <span className="ml-2 flex shrink-0 items-center">
                  {serverBadge}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Center - Title / Unread indicator (inlined left in mobile zen) */}
        {mobileZen ? (
          <div
            className="relative z-10 flex min-w-0 flex-1 items-center pl-3 pr-1"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            <span className="truncate text-sm font-semibold text-foreground">
              {hideTitle ? '' : title}
            </span>
            {native && (
              <Badge
                variant="subtle"
                className={cn(SERVER_BADGE_CLASS, 'ml-2')}
              >
                {serverLabel}
              </Badge>
            )}
          </div>
        ) : (
          // Flex centering, not translate(-50%): a half-pixel transform blurs the title text
          <div
            className={
              isMobile
                ? // In flow: the bug and theme controls leave too little room to
                  // overlay the title on a phone.
                  'flex min-w-0 flex-1 items-center justify-center overflow-hidden pt-1'
                : 'pointer-events-none absolute inset-0 flex items-center justify-center pt-1'
            }
            style={isMobile ? undefined : { paddingLeft: contentInset }}
          >
            <div
              className={cn(
                'pointer-events-auto flex items-center gap-2 px-2',
                isMobile ? 'min-w-0 max-w-full' : 'max-w-[50%]'
              )}
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            >
              {native && (zenMode || isMobile) && serverBadge}
              {/* The project canvas portals its search box here */}
              {!isMobile && (
                <div
                  ref={titleBarSlotRef(TITLEBAR_CENTER_SLOT_ID)}
                  className="flex items-center empty:hidden"
                />
              )}
              <div className="min-w-0">
                <UnreadBell title={title} hideTitle={hideTitle} />
              </div>
            </div>
          </div>
        )}

        {/* Right side - Actions + Windows/Linux window controls (hidden in zen) */}
        <div
          className={cn('flex shrink-0 items-center pt-1', isMobile && 'pr-2')}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          {mobileZen && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  onClick={toggleZenMode}
                  variant="ghost"
                  size="icon-xs"
                  className="rounded-none text-foreground/70 hover:text-foreground"
                  aria-label="Exit zen mode"
                  data-testid="toggle-zen-mode"
                >
                  <Minimize2 className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                Exit zen mode{' '}
                <Kbd className="ml-1">
                  {formatShortcutDisplay(
                    (preferences?.keybindings?.toggle_zen_mode ||
                      DEFAULT_KEYBINDINGS.toggle_zen_mode) as string
                  )}
                </Kbd>
              </TooltipContent>
            </Tooltip>
          )}
          {!zenMode && (
            <div className="flex items-center gap-1">
              {/* Line-art bug icon: the clearest "report a problem" signal. Shown on
                native, web and mobile so a report can be filed from anywhere. */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={() => useUIStore.getState().setBugReportOpen(true)}
                    variant="ghost"
                    size="icon-xs"
                    className="rounded-none text-foreground/70 hover:text-foreground"
                    title="Report a bug"
                    aria-label="Report a bug"
                    aria-haspopup="dialog"
                    aria-expanded={bugReportOpen}
                    data-feature="header.bug"
                    data-testid="report-bug"
                  >
                    <Bug className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Report a bug</TooltipContent>
              </Tooltip>
              <ThemeToggle />
              <UpdatesIndicator />
              {/* The session view portals its actions and close button here */}
              {!isMobile && (
                <div
                  ref={titleBarSlotRef(TITLEBAR_ACTIONS_SLOT_ID)}
                  className="flex items-center empty:hidden gap-1"
                />
              )}
              {/* The right panel portals its Open in / Add tab actions here */}
              {!isMobile && (
                <div
                  ref={titleBarSlotRef(TITLEBAR_RIGHT_PANEL_SLOT_ID)}
                  className="flex items-center empty:hidden gap-1"
                />
              )}
              {/* The chat toolbar portals its thread details menu here, next to
                the right panel toggle in the top right corner */}
              <div
                ref={titleBarSlotRef(TITLEBAR_THREAD_DETAILS_SLOT_ID)}
                className="flex items-center empty:hidden"
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={toggleFileBrowser}
                    variant="ghost"
                    size="icon-xs"
                    className={cn(
                      'rounded-none text-foreground/70 hover:text-foreground',
                      fileBrowserVisible && 'bg-muted/50 text-foreground'
                    )}
                    aria-pressed={fileBrowserVisible}
                    aria-label={
                      fileBrowserVisible
                        ? 'Hide right panel'
                        : 'Show right panel'
                    }
                    data-testid="toggle-file-browser"
                  >
                    <PanelRight className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {fileBrowserVisible ? 'Hide' : 'Show'} Right Panel{' '}
                  <Kbd className="ml-1">{fileBrowserShortcut}</Kbd>
                </TooltipContent>
              </Tooltip>
            </div>
          )}
          {native && isClientLinux && <LinuxWindowControls />}
        </div>
      </div>
    </div>
  )
}

export default TitleBar
