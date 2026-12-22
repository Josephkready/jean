import { GitBranch, Rabbit, type LucideIcon } from '@/components/icons/reicon'
import { BackendLabel, getBackendIcon } from '@/components/ui/backend-label'
import { useInstalledBackends } from '@/hooks/useInstalledBackends'
import { InlineField } from '@/components/preferences/InlineField'
import { Switch } from '@/components/ui/switch'
import {
  getRequiredBackends,
  resolveActiveBackends,
} from '@/lib/active-backends'
import { usePatchPreferences, usePreferences } from '@/services/preferences'
import { useSettingsTargetServerId } from '@/lib/settings-target'
import { cn } from '@/lib/utils'
import type { PreferencePane } from '@/store/ui-store'
import type { CliBackend } from '@/types/preferences'
import { GeneralPane } from './GeneralPane'
import { AntigravityPane } from './AntigravityPane'
import { MusePane } from './MusePane'
import { CliExtraArgsSection } from './CliExtraArgsSection'
import {
  ClaudeProvidersSection,
  CodexProvidersSection,
  PiProvidersSection,
} from './BackendProviders'

const CLI_BACKEND_PANES = [
  'claude',
  'codex',
  'opencode',
  'cursor',
  'pi',
  'commandcode',
  'grok',
  'kimi',
  'devin',
  'antigravity',
  'muse',
] as const satisfies readonly (CliBackend & PreferencePane)[]

const TOOL_PANES = [
  { id: 'github', name: 'Git Provider', icon: GitBranch },
  { id: 'coderabbit', name: 'CodeRabbit CLI', icon: Rabbit },
] as const satisfies readonly {
  id: PreferencePane
  name: string
  icon: LucideIcon
}[]

export type BackendPane =
  | (typeof CLI_BACKEND_PANES)[number]
  | (typeof TOOL_PANES)[number]['id']

const BACKEND_PANES: readonly PreferencePane[] = [
  ...CLI_BACKEND_PANES,
  ...TOOL_PANES.map(tool => tool.id),
]

export function isBackendPane(pane: PreferencePane): pane is BackendPane {
  return BACKEND_PANES.includes(pane)
}

function isCliBackendPane(
  pane: BackendPane
): pane is (typeof CLI_BACKEND_PANES)[number] {
  return (CLI_BACKEND_PANES as readonly string[]).includes(pane)
}

function BackendContent({ backend }: { backend: BackendPane }) {
  return (
    <>
      <BackendSettings backend={backend} />
      {isCliBackendPane(backend) && <CliExtraArgsSection backend={backend} />}
    </>
  )
}

function BackendSettings({ backend }: { backend: BackendPane }) {
  switch (backend) {
    case 'antigravity':
      return <AntigravityPane />
    case 'muse':
      return <MusePane />
    case 'claude':
      return (
        <>
          <GeneralPane scope="claude" />
          <ClaudeProvidersSection />
        </>
      )
    case 'codex':
      return (
        <>
          <GeneralPane scope="codex" />
          <CodexProvidersSection />
        </>
      )
    case 'pi':
      return (
        <>
          <GeneralPane scope="pi" />
          <PiProvidersSection />
        </>
      )
    default:
      return <GeneralPane scope={backend} />
  }
}

/** Hidden backends are not probed at startup and do not show in pickers. */
function BackendVisibilityField({ backend }: { backend: CliBackend }) {
  const { data: preferences } = usePreferences(useSettingsTargetServerId())
  const patchPreferences = usePatchPreferences()
  if (!preferences) return null

  const active = resolveActiveBackends(preferences)
  const required = getRequiredBackends(preferences).has(backend)
  const setVisible = (visible: boolean) => {
    const next = new Set<CliBackend>(active ?? CLI_BACKEND_PANES)
    if (visible) next.add(backend)
    else next.delete(backend)
    patchPreferences.mutate({ active_backends: [...next] })
  }

  return (
    <InlineField
      label="Show in model picker"
      htmlFor={`backend-visible-${backend}`}
      description={
        required
          ? 'Always on: your default backend or a Magic prompt uses it.'
          : 'When off, Jean does not check this CLI at startup.'
      }
    >
      <Switch
        id={`backend-visible-${backend}`}
        checked={required || !active || active.has(backend)}
        disabled={required || patchPreferences.isPending}
        onCheckedChange={setVisible}
      />
    </InlineField>
  )
}

function BackendTab({
  selected,
  muted,
  onSelect,
  children,
}: {
  selected: boolean
  muted: boolean
  onSelect: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onSelect}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors [&_svg]:size-4',
        selected
          ? 'bg-muted font-medium text-foreground'
          : muted
            ? 'text-muted-foreground/70 hover:bg-muted/60 hover:text-foreground'
            : 'text-foreground hover:bg-muted/60'
      )}
    >
      {children}
    </button>
  )
}

/** One Settings pane for every AI backend and Git tool, switched by a tab strip. */
export function BackendsPane({
  backend,
  onBackendChange,
}: {
  backend: BackendPane
  onBackendChange: (backend: BackendPane) => void
}) {
  const serverId = useSettingsTargetServerId()
  const { installedBackends } = useInstalledBackends({ serverId, all: true })
  const installed = new Set<CliBackend>(installedBackends)
  const orderedBackends = [
    ...CLI_BACKEND_PANES.filter(id => installed.has(id)),
    ...CLI_BACKEND_PANES.filter(id => !installed.has(id)),
  ]

  return (
    <div className="space-y-10">
      <div
        role="tablist"
        aria-label="Backends"
        className="flex flex-wrap gap-1 border-b border-border pb-3"
      >
        {orderedBackends.map(id => {
          const Icon = getBackendIcon(id)
          return (
            <BackendTab
              key={id}
              selected={backend === id}
              muted={!installed.has(id)}
              onSelect={() => onBackendChange(id)}
            >
              <Icon aria-hidden="true" />
              <BackendLabel backend={id} />
            </BackendTab>
          )
        })}
        {TOOL_PANES.map(tool => (
          <BackendTab
            key={tool.id}
            selected={backend === tool.id}
            muted={false}
            onSelect={() => onBackendChange(tool.id)}
          >
            <tool.icon aria-hidden="true" />
            {tool.name}
          </BackendTab>
        ))}
      </div>
      <div id={`pref-pane-${backend}`} role="tabpanel" className="space-y-10">
        {isCliBackendPane(backend) && (
          <BackendVisibilityField backend={backend} />
        )}
        <BackendContent backend={backend} />
      </div>
    </div>
  )
}
