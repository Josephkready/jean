import type { AppPreferences, CliBackend } from '@/types/preferences'

/** Backends offered when the user has not chosen a list in Settings. */
const DEFAULT_ACTIVE_BACKENDS: readonly CliBackend[] = [
  'claude',
  'codex',
  'antigravity',
]

type ActiveBackendPreferences = Partial<
  Pick<
    AppPreferences,
    | 'active_backends'
    | 'default_backend'
    | 'favorite_models'
    | 'magic_models_auto_initialized'
    | 'magic_prompt_backends'
  >
>

/** Backends that cannot be hidden: the default one and those Magic prompts run. */
export function getRequiredBackends(
  preferences: ActiveBackendPreferences
): Set<CliBackend> {
  const required = new Set<CliBackend>([
    (preferences.default_backend as CliBackend | undefined) ?? 'claude',
  ])
  for (const backend of Object.values(
    preferences.magic_prompt_backends ?? {}
  )) {
    if (backend) required.add(backend as CliBackend)
  }
  return required
}

/**
 * Backends Jean probes and offers in pickers. Each probe starts a CLI on the
 * server, so CLIs nobody uses are skipped. `null` means every backend: first
 * run detection must still find whatever is installed.
 *
 * `include` keeps the backend of an open session usable even when hidden:
 * sending is blocked for a backend that is not in the installed list.
 */
export function resolveActiveBackends(
  preferences: ActiveBackendPreferences | null | undefined,
  include?: CliBackend | null
): Set<CliBackend> | null {
  if (!preferences?.magic_models_auto_initialized) return null
  const active = getRequiredBackends(preferences)
  if (preferences.active_backends) {
    for (const backend of preferences.active_backends) active.add(backend)
  } else {
    for (const backend of DEFAULT_ACTIVE_BACKENDS) active.add(backend)
    // Favorite keys are "backend:model" or "backend@account:model".
    for (const favorite of preferences.favorite_models ?? []) {
      const backend = favorite.split(':')[0]?.split('@')[0]
      if (backend) active.add(backend as CliBackend)
    }
  }
  if (include) active.add(include)
  return active
}
