import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('web disconnect recovery UI', () => {
  const source = readFileSync(`${process.cwd()}/src/App.tsx`, 'utf8')

  it('does not ship the old reloading overlay', () => {
    expect(source).not.toContain('WebReloadingOverlay')
  })
})
