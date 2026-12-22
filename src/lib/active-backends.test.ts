import { describe, expect, it } from 'vitest'
import { getRequiredBackends, resolveActiveBackends } from './active-backends'
import type { MagicPromptBackends } from '@/types/preferences'

const magic = (backends: Record<string, string | null>) =>
  backends as unknown as MagicPromptBackends
const initialized = { magic_models_auto_initialized: true }

describe('resolveActiveBackends', () => {
  it('allows every backend until first-run detection finished', () => {
    expect(resolveActiveBackends(undefined)).toBeNull()
    expect(
      resolveActiveBackends({ magic_models_auto_initialized: false })
    ).toBeNull()
  })

  it('defaults to the common backends plus the ones the user picked elsewhere', () => {
    expect(
      [
        ...(resolveActiveBackends({
          ...initialized,
          default_backend: 'grok',
          magic_prompt_backends: magic({ a: 'pi', b: null }),
          favorite_models: ['cursor:cursor/auto', 'claude@me:claude-opus-5-5'],
        }) ?? []),
      ].sort()
    ).toEqual(['antigravity', 'claude', 'codex', 'cursor', 'grok', 'pi'])
  })

  it('uses the saved list, but never hides a backend that is still needed', () => {
    expect(
      [
        ...(resolveActiveBackends({
          ...initialized,
          active_backends: ['opencode'],
          default_backend: 'claude',
          magic_prompt_backends: magic({ a: 'codex' }),
          favorite_models: ['cursor:cursor/auto'],
        }) ?? []),
      ].sort()
    ).toEqual(['claude', 'codex', 'opencode'])
  })

  it('keeps the backend of an open session active', () => {
    expect(resolveActiveBackends(initialized, 'grok')?.has('grok')).toBe(true)
    expect(resolveActiveBackends(initialized)?.has('grok')).toBe(false)
  })
})

describe('getRequiredBackends', () => {
  it('falls back to Claude when no default backend is saved', () => {
    expect([...getRequiredBackends({})]).toEqual(['claude'])
  })
})
