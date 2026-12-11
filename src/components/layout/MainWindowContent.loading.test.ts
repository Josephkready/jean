import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('MainWindowContent project loading fallback', () => {
  const source = readFileSync(
    `${process.cwd()}/src/components/layout/MainWindowContent.tsx`,
    'utf8'
  )

  // Issue #75: a view chunk that is still loading must not put the
  // full-screen "Loading Jean..." screen back over the app.
  it('shows an in-area spinner, not the full-screen loading screen', () => {
    expect(source).not.toContain('JeanLoadingScreen')
    expect(source).toContain('fallback={<ViewLoading />}')
    expect(source).not.toContain('Loading project')
  })
})
