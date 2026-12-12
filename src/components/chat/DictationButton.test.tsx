import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { DictationButton } from './DictationButton'

const hook = vi.hoisted(() => ({
  state: 'idle' as string,
  start: vi.fn(),
  stop: vi.fn(),
  options: null as null | {
    onText: (text: string, done: boolean) => void
    onError: (message: string) => void
  },
}))

vi.mock('./hooks/useDictation', () => ({
  useDictation: (options: typeof hook.options) => {
    hook.options = options
    return { state: hook.state, start: hook.start, stop: hook.stop }
  },
}))

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: () => null,
}))

let ta: HTMLTextAreaElement

beforeEach(() => {
  hook.state = 'idle'
  hook.start.mockReset()
  hook.stop.mockReset()
  vi.mocked(toast.error).mockClear()
  ta = document.createElement('textarea')
  document.body.appendChild(ta)
})

afterEach(() => {
  cleanup()
  ta.remove()
})

describe('DictationButton', () => {
  it('makes the textarea read-only when dictation starts', () => {
    ta.value = ''
    render(<DictationButton inputRef={{ current: ta }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }))
    expect(hook.start).toHaveBeenCalledTimes(1)
    expect(ta.readOnly).toBe(true)
  })

  it('restores editing and reports the error when dictation fails', () => {
    ta.value = ''
    render(<DictationButton inputRef={{ current: ta }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }))
    act(() => hook.options?.onError('boom'))
    expect(ta.readOnly).toBe(false)
    expect(toast.error).toHaveBeenCalledWith('Dictation failed: boom')
  })

  it('restores editing when the user cancels while starting', () => {
    ta.value = ''
    const { rerender } = render(<DictationButton inputRef={{ current: ta }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }))
    expect(ta.readOnly).toBe(true)
    hook.state = 'starting'
    rerender(<DictationButton inputRef={{ current: ta }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }))
    expect(ta.readOnly).toBe(false)
    expect(hook.stop).toHaveBeenCalledTimes(1)
  })

  it('keeps the text around the cursor and places the caret after the dictated text', () => {
    ta.value = 'ab'
    ta.setSelectionRange(1, 1)
    const { rerender } = render(<DictationButton inputRef={{ current: ta }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }))
    expect(hook.start).toHaveBeenCalledTimes(1)

    hook.state = 'recording'
    rerender(<DictationButton inputRef={{ current: ta }} />)
    act(() => hook.options?.onText('hello', false))
    expect(ta.readOnly).toBe(true)
    expect(ta.value).toContain('hello')
    expect(ta.value.startsWith('a')).toBe(true)

    act(() => hook.options?.onText('hello there', true))
    expect(ta.readOnly).toBe(false)
    expect(document.activeElement).toBe(ta)
    expect(ta.value).toContain('hello there')
    expect(ta.value.endsWith('b')).toBe(true)
    expect(ta.selectionStart).toBe(
      ta.value.indexOf('hello there') + 'hello there'.length
    )
  })
})
