import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CheckpointTurnRestoreButton } from './CheckpointTurnRestoreButton'

const { listAiCheckpoints, toastError } = vi.hoisted(() => ({
  listAiCheckpoints: vi.fn(),
  toastError: vi.fn(),
}))
vi.mock('@/services/checkpoints', () => ({
  checkpointQueryKeys: { worktree: (id: string) => ['ai-checkpoints', id] },
  listAiCheckpoints,
}))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('./CheckpointRestoreDialog', () => ({
  CheckpointRestoreDialog: ({
    open,
    checkpoint,
  }: {
    open: boolean
    checkpoint: { id: string }
  }) => (open ? <div role="dialog">{checkpoint.id}</div> : null),
}))

const renderButton = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CheckpointTurnRestoreButton
        userMessageId="u1"
        worktreeId="wt1"
        hasFileEdits
      />
    </QueryClientProvider>
  )

describe('CheckpointTurnRestoreButton loading', () => {
  beforeEach(() => {
    listAiCheckpoints.mockReset()
    toastError.mockReset()
  })

  it('loads the checkpoint list only after a tap, then opens the dialog', async () => {
    listAiCheckpoints.mockResolvedValue([
      { id: 'cp0', userMessageId: 'u0' },
      { id: 'cp1', userMessageId: 'u1' },
    ])
    renderButton()
    const button = await screen.findByRole('button', { name: /restore files/i })
    expect(listAiCheckpoints).not.toHaveBeenCalled()

    await userEvent.click(button)
    expect((await screen.findByRole('dialog')).textContent).toBe('cp1')
  })

  it('says so when the prompt has no checkpoint', async () => {
    listAiCheckpoints.mockResolvedValue([])
    renderButton()
    await userEvent.click(
      await screen.findByRole('button', { name: /restore files/i })
    )
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringContaining('No checkpoint found')
      )
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
