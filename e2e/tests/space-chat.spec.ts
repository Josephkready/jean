import { test, expect, openWorktreesPage } from '../fixtures/tauri-mock'
import { project, worktree1 } from '../fixtures/invoke-handlers'
import { createSession } from '../fixtures/mock-data'

const base = {
  ...worktree1,
  id: 'base-worktree',
  name: 'Base Session',
  branch: project.default_branch,
  path: project.path,
  session_type: 'base',
  order: 0,
  sessions: [createSession({ id: 'base-session', name: 'My chat' })],
}

test.use({ responseOverrides: { list_worktrees: [base] } })

test('a space opens straight into its chat; its worktree list is one menu away', async ({
  mockPage,
}) => {
  const canvasRows = mockPage.locator(
    '[data-pdnd-worktree-scope="canvas-worktree-list"]'
  )
  const composer = mockPage.locator('[data-chat-input]')

  // The project is selected at startup. The first load compiles the app.
  await expect(composer).toBeVisible({ timeout: 20_000 })
  await expect(canvasRows.first()).toBeHidden()

  await openWorktreesPage(mockPage, 'Test Project')
  await expect(canvasRows.first()).toBeVisible()
  await expect(composer).toBeHidden()

  await mockPage.getByTestId(`project-row-${project.id}`).click()
  await expect(composer).toBeVisible()
  await expect(canvasRows.first()).toBeHidden()
})
