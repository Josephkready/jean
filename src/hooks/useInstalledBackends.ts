import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useClaudeCliStatus, useClaudeCliAuth } from '@/services/claude-cli'
import { useCodexCliStatus, useCodexCliAuth } from '@/services/codex-cli'
import {
  useOpencodeCliStatus,
  useOpencodeCliAuth,
} from '@/services/opencode-cli'
import { useCursorCliStatus, useCursorCliAuth } from '@/services/cursor-cli'
import { usePiCliStatus, usePiCliAuth } from '@/services/pi-cli'
import {
  useCommandCodeCliStatus,
  useCommandCodeCliAuth,
} from '@/services/commandcode-cli'
import { useGrokCliStatus, useGrokCliAuth } from '@/services/grok-cli'
import { useKimiCliStatus, useKimiCliAuth } from '@/services/kimi-cli'
import {
  useAntigravityCliStatus,
  useAntigravityCliAuth,
} from '@/services/antigravity-cli'
import { useMuseCliStatus, useMuseCliAuth } from '@/services/muse-cli'
import { useDevinCliStatus, useDevinCliAuth } from '@/services/devin-cli'
import { usePreferences } from '@/services/preferences'
import { resolveActiveBackends } from '@/lib/active-backends'
import type { CliBackend } from '@/types/preferences'

interface BackendProbeOptions {
  enabled?: boolean
  serverId?: string
  /** Probe every backend, also the ones hidden in Settings. */
  all?: boolean
  /** Backend of the open session: probed even when hidden. */
  include?: CliBackend | null
}

/** Defaults probed while preferences load, so their CLI checks start in parallel with the preferences request. */
const EAGER_PROBE_BACKENDS = new Set<CliBackend>([
  'claude',
  'codex',
  'antigravity',
])

/** Decides which backends to probe. While preferences load, only the eager defaults are probed. */
function useBackendProbeGate({
  enabled = true,
  serverId,
  all = false,
  include,
}: BackendProbeOptions) {
  const { data: preferences, isLoading } = usePreferences(serverId)
  const active = useMemo(
    () => (all ? null : resolveActiveBackends(preferences, include)),
    [all, include, preferences]
  )
  const waiting = !all && isLoading
  const isActive = useCallback(
    (backend: CliBackend) => !waiting && (!active || active.has(backend)),
    [active, waiting]
  )
  return {
    isActive,
    waiting: enabled && waiting,
    probe: (backend: CliBackend) =>
      enabled &&
      (waiting ? EAGER_PROBE_BACKENDS.has(backend) : isActive(backend)),
  }
}

/**
 * Backend is usable for chat/sends when installed and not known-unauthenticated.
 * While auth is still loading (`authenticated` undefined), treat as usable so the
 * picker/send path doesn't flash empty or false blocks; once auth resolves to
 * false, exclude it from "usable" lists.
 */
export function isBackendUsable(
  installed: boolean | undefined,
  authenticated: boolean | undefined
): boolean {
  if (!installed) return false
  // Auth not resolved yet — keep usable so picker doesn't flash empty
  if (authenticated === undefined) return true
  return authenticated
}

/** Timeout is unknown, not signed-out — don't collapse it into `false`. */
function resolvedAuth(
  installed: boolean | undefined,
  auth:
    | { authenticated?: boolean; timedOut?: boolean; timed_out?: boolean }
    | undefined
): boolean | undefined {
  if (!installed) return undefined
  if (auth?.timedOut || auth?.timed_out) return undefined
  return auth?.authenticated
}

/**
 * Returns backends whose CLIs are currently installed.
 *
 * Use this to filter backend/model selection UI so users can pick any installed
 * backend (including ones that still need login). Auth is checked at send time
 * and shown in backend settings — hiding unauthenticated backends made defaults
 * and model pickers look broken when auth probes false-negative (issue #627/#649).
 */
export function useInstalledBackends(options: BackendProbeOptions = {}) {
  const { serverId } = options
  const { isActive, probe, waiting } = useBackendProbeGate(options)
  const claude = useClaudeCliStatus({ enabled: probe('claude'), serverId })
  const codex = useCodexCliStatus({ enabled: probe('codex'), serverId })
  const opencode = useOpencodeCliStatus({
    enabled: probe('opencode'),
    serverId,
  })
  const cursor = useCursorCliStatus({ enabled: probe('cursor'), serverId })
  const pi = usePiCliStatus({ enabled: probe('pi'), serverId })
  const commandcode = useCommandCodeCliStatus({
    enabled: probe('commandcode'),
    serverId,
  })
  const grok = useGrokCliStatus({ enabled: probe('grok'), serverId })
  const kimi = useKimiCliStatus({ enabled: probe('kimi'), serverId })
  const antigravity = useAntigravityCliStatus({
    enabled: probe('antigravity'),
    serverId,
  })
  const muse = useMuseCliStatus({ enabled: probe('muse'), serverId })
  const devin = useDevinCliStatus({ enabled: probe('devin'), serverId })

  const installedBackends = useMemo(() => {
    const backends: CliBackend[] = []
    if (claude.data?.installed && isActive('claude')) backends.push('claude')
    if (codex.data?.installed && isActive('codex')) backends.push('codex')
    if (opencode.data?.installed && isActive('opencode'))
      backends.push('opencode')
    if (cursor.data?.installed && isActive('cursor')) backends.push('cursor')
    if (pi.data?.installed && isActive('pi')) backends.push('pi')
    if (commandcode.data?.installed && isActive('commandcode'))
      backends.push('commandcode')
    if (grok.data?.installed && isActive('grok')) backends.push('grok')
    if (kimi.data?.installed && isActive('kimi')) backends.push('kimi')
    if (devin.data?.installed && isActive('devin')) backends.push('devin')
    if (antigravity.data?.installed && isActive('antigravity'))
      backends.push('antigravity')
    if (muse.data?.installed && isActive('muse')) backends.push('muse')
    return backends
  }, [
    isActive,
    claude.data?.installed,
    codex.data?.installed,
    opencode.data?.installed,
    cursor.data?.installed,
    pi.data?.installed,
    commandcode.data?.installed,
    grok.data?.installed,
    kimi.data?.installed,
    devin.data?.installed,
    antigravity.data?.installed,
    muse.data?.installed,
  ])

  const isLoading =
    waiting ||
    claude.isLoading ||
    codex.isLoading ||
    opencode.isLoading ||
    cursor.isLoading ||
    pi.isLoading ||
    commandcode.isLoading ||
    grok.isLoading ||
    kimi.isLoading ||
    antigravity.isLoading ||
    muse.isLoading ||
    devin.isLoading

  return {
    installedBackends,
    isLoading,
  }
}

/**
 * Auth status per installed backend. `undefined` means still loading / not probed.
 * Prefer this (plus `isBackendUsable`) when you need login-aware send gates.
 */
export function useBackendAuthStatuses(
  options: Omit<BackendProbeOptions, 'serverId'> = {}
) {
  const { probe, waiting } = useBackendProbeGate(options)
  const claude = useClaudeCliStatus({ enabled: probe('claude') })
  const codex = useCodexCliStatus({ enabled: probe('codex') })
  const opencode = useOpencodeCliStatus({ enabled: probe('opencode') })
  const cursor = useCursorCliStatus({ enabled: probe('cursor') })
  const pi = usePiCliStatus({ enabled: probe('pi') })
  const commandcode = useCommandCodeCliStatus({ enabled: probe('commandcode') })
  const grok = useGrokCliStatus({ enabled: probe('grok') })
  const kimi = useKimiCliStatus({ enabled: probe('kimi') })
  const devin = useDevinCliStatus({ enabled: probe('devin') })
  const antigravity = useAntigravityCliStatus({ enabled: probe('antigravity') })
  const muse = useMuseCliStatus({ enabled: probe('muse') })

  const claudeAuth = useClaudeCliAuth({
    enabled: probe('claude') && !!claude.data?.installed,
  })
  const codexAuth = useCodexCliAuth({
    enabled: probe('codex') && !!codex.data?.installed,
  })
  const opencodeAuth = useOpencodeCliAuth({
    enabled: probe('opencode') && !!opencode.data?.installed,
  })
  const cursorAuth = useCursorCliAuth({
    enabled: probe('cursor') && !!cursor.data?.installed,
  })
  const piAuth = usePiCliAuth({
    enabled: probe('pi') && !!pi.data?.installed,
  })
  const commandcodeAuth = useCommandCodeCliAuth({
    enabled: probe('commandcode') && !!commandcode.data?.installed,
  })
  const grokAuth = useGrokCliAuth({
    enabled: probe('grok') && !!grok.data?.installed,
  })
  const kimiAuth = useKimiCliAuth({
    enabled: probe('kimi') && !!kimi.data?.installed,
  })
  const devinAuth = useDevinCliAuth({
    enabled: probe('devin') && !!devin.data?.installed,
  })
  const antigravityAuth = useAntigravityCliAuth({
    enabled: probe('antigravity') && !!antigravity.data?.installed,
  })
  const museAuth = useMuseCliAuth({
    enabled: probe('muse') && !!muse.data?.installed,
  })

  const authByBackend = useMemo(() => {
    const map: Partial<Record<CliBackend, boolean | undefined>> = {
      claude: resolvedAuth(claude.data?.installed, claudeAuth.data),
      codex: resolvedAuth(codex.data?.installed, codexAuth.data),
      opencode: resolvedAuth(opencode.data?.installed, opencodeAuth.data),
      cursor: resolvedAuth(cursor.data?.installed, cursorAuth.data),
      pi: resolvedAuth(pi.data?.installed, piAuth.data),
      commandcode: resolvedAuth(
        commandcode.data?.installed,
        commandcodeAuth.data
      ),
      grok: resolvedAuth(grok.data?.installed, grokAuth.data),
      kimi: resolvedAuth(kimi.data?.installed, kimiAuth.data),
      antigravity: resolvedAuth(
        antigravity.data?.installed,
        antigravityAuth.data
      ),
      muse: resolvedAuth(muse.data?.installed, museAuth.data),
      devin: resolvedAuth(devin.data?.installed, devinAuth.data),
    }
    return map
  }, [
    claude.data?.installed,
    claudeAuth.data,
    codex.data?.installed,
    codexAuth.data,
    opencode.data?.installed,
    opencodeAuth.data,
    cursor.data?.installed,
    cursorAuth.data,
    pi.data?.installed,
    piAuth.data,
    commandcode.data?.installed,
    commandcodeAuth.data,
    grok.data?.installed,
    grokAuth.data,
    kimi.data?.installed,
    kimiAuth.data,
    antigravity.data?.installed,
    antigravityAuth.data,
    muse.data?.installed,
    museAuth.data,
    devin.data?.installed,
    devinAuth.data,
  ])

  const isStatusLoading =
    waiting ||
    claude.isLoading ||
    codex.isLoading ||
    opencode.isLoading ||
    cursor.isLoading ||
    pi.isLoading ||
    commandcode.isLoading ||
    grok.isLoading ||
    kimi.isLoading ||
    antigravity.isLoading ||
    muse.isLoading ||
    devin.isLoading

  const isAuthLoading =
    (!!claude.data?.installed && claudeAuth.isLoading) ||
    (!!codex.data?.installed && codexAuth.isLoading) ||
    (!!opencode.data?.installed && opencodeAuth.isLoading) ||
    (!!cursor.data?.installed && cursorAuth.isLoading) ||
    (!!pi.data?.installed && piAuth.isLoading) ||
    (!!commandcode.data?.installed && commandcodeAuth.isLoading) ||
    (!!grok.data?.installed && grokAuth.isLoading) ||
    (!!kimi.data?.installed && kimiAuth.isLoading) ||
    (!!antigravity.data?.installed && antigravityAuth.isLoading) ||
    (!!muse.data?.installed && museAuth.isLoading) ||
    (!!devin.data?.installed && devinAuth.isLoading)

  const authQueries = {
    claude: [claude, claudeAuth],
    codex: [codex, codexAuth],
    opencode: [opencode, opencodeAuth],
    cursor: [cursor, cursorAuth],
    pi: [pi, piAuth],
    commandcode: [commandcode, commandcodeAuth],
    grok: [grok, grokAuth],
    kimi: [kimi, kimiAuth],
    antigravity: [antigravity, antigravityAuth],
    muse: [muse, museAuth],
    devin: [devin, devinAuth],
  } as const
  const authQueriesRef = useRef(authQueries)
  // Latest-ref sync: intentionally runs after every render (authQueries is rebuilt each render).
  useLayoutEffect(() => {
    authQueriesRef.current = authQueries
  })

  /**
   * Re-probe one backend's auth, bypassing the cached result. A cached `false`
   * can be stale (expired cache entry, failed probe, login in another window),
   * so callers re-check before blocking the user.
   */
  const refetchAuth = useCallback(
    async (backend: CliBackend): Promise<boolean | undefined> => {
      const [status, auth] = authQueriesRef.current[backend]
      const { data } = await auth.refetch()
      return resolvedAuth(status.data?.installed, data)
    },
    []
  )

  return {
    authByBackend,
    refetchAuth,
    isLoading: isStatusLoading || isAuthLoading,
  }
}
