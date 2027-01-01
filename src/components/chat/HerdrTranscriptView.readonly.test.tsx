import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@/test/test-utils'
import type { HerdrSession, HerdrTranscriptResponse } from '@/types/herdr'
import { HerdrTranscriptView } from './HerdrTranscriptView'

// Real MessageList and MessageItem: the point is what they render.
const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('@/lib/transport', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  invoke: (command: string) => mocks.invoke(command),
}))

const session: HerdrSession = {
  sessionId: '99999999-9999-4999-8999-999999999999',
  paneId: 'w1:p1',
  workspaceId: 'w1',
  title: 'Read only',
  agent: 'claude',
  status: 'blocked',
  cwd: '/srv/app',
  isLive: true,
  lastActivityAt: 100,
}

const review = `Review done.

<<<FINDING>>>
severity: error
file: src/a.ts
line: 3
title: Invented bug
description: Something is wrong.
code: |
  const a = 1
suggestions:
- label: Change it
  code: |
    const a = 2
<<<END_FINDING>>>`

describe('HerdrTranscriptView read-only', () => {
  it('renders no control that answers, approves or fixes', async () => {
    const response: HerdrTranscriptResponse = {
      sessionId: session.sessionId,
      cwd: session.cwd,
      lastActivityAt: 100,
      transcriptFound: true,
      truncated: false,
      messages: [
        {
          id: 'u1',
          session_id: session.sessionId,
          role: 'user',
          content: 'Review it',
          timestamp: 100,
          tool_calls: [],
        },
        {
          id: 'a1',
          session_id: session.sessionId,
          role: 'assistant',
          content: '',
          timestamp: 100,
          tool_calls: [
            { id: 'e1', name: 'Edit', input: { file_path: '/srv/app/b.ts' } },
            {
              id: 'r1',
              name: 'Read',
              input: { file_path: '/srv/app/src/a.ts' },
            },
            {
              id: 'q1',
              name: 'AskUserQuestion',
              input: {
                questions: [
                  {
                    question: 'Which database?',
                    multiSelect: false,
                    options: [{ label: 'SQLite' }, { label: 'Postgres' }],
                  },
                ],
              },
            },
            { id: 'p1', name: 'ExitPlanMode', input: { plan: 'Do it' } },
          ],
          content_blocks: [
            { type: 'tool_use', tool_call_id: 'e1' },
            { type: 'tool_use', tool_call_id: 'r1' },
            { type: 'tool_use', tool_call_id: 'q1' },
            { type: 'tool_use', tool_call_id: 'p1' },
          ],
        },
        {
          id: 'a2',
          session_id: session.sessionId,
          role: 'assistant',
          content: review,
          timestamp: 100,
          tool_calls: [],
          content_blocks: [{ type: 'text', text: review }],
        },
      ],
    }
    mocks.invoke.mockImplementation(async (command: string) =>
      command === 'read_herdr_session' ? response : undefined
    )

    render(<HerdrTranscriptView session={session} />)
    expect(await screen.findByText('#1: Invented bug')).toBeInTheDocument()

    for (const name of [
      /^fix/i,
      /approve/i,
      /^skip/i,
      /^open /i,
      /submit/i,
      /restore/i,
    ]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})
