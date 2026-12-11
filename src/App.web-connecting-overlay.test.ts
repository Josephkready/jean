import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('web connecting overlay', () => {
  const source = readFileSync(`${process.cwd()}/src/App.tsx`, 'utf8')
  const loadingScreenSource = readFileSync(
    `${process.cwd()}/src/components/shared/JeanLoadingScreen.tsx`,
    'utf8'
  )

  it('uses a stable system font while preferences load', () => {
    expect(loadingScreenSource).toContain(
      'fontFamily: \'system-ui, -apple-system, "Segoe UI", sans-serif\''
    )
  })

  it('loads the server platform for both local and remote backends', () => {
    expect(source).toMatch(
      /useEffect\(\(\) => \{\s*invoke<'mac' \| 'windows' \| 'linux'>\('get_server_platform'\)/
    )
  })
})
