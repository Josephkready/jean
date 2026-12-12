import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { DictationButton } from './DictationButton'

const hook = vi.hoisted(() => ({
  state: 'idle' as string,
  start: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
  options: null as null | {
    onText: (text: string, done: boolean) => void
    onError: (message: string) => void
  },
}))

vi.mock('./hooks/useDictation', () => ({
  useDictation: (options: typeof hook.options) => {
    hook.options = options
    return {
      state: hook.state,
      start: hook.start,
      stop: hook.stop,
      cancel: hook.cancel,
    }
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
  hook.cancel.mockReset()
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

  // #79: a message sent while listening came back into the input, because
  // the next dictation update rewrote the cleared box.
  it('stops dictation and writes nothing more once a send clears the input (#79)', () => {
    ta.value = ''
    const { rerender } = render(<DictationButton inputRef={{ current: ta }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }))
    hook.state = 'recording'
    rerender(<DictationButton inputRef={{ current: ta }} />)
    act(() => hook.options?.onText('fix the login bug', false))
    expect(ta.value).toBe('fix the login bug')

    ta.value = '' // what ChatInput's clearInputState does on send
    act(() => hook.options?.onText('fix the login bug now', true))

    expect(ta.value).toBe('')
    expect(hook.cancel).toHaveBeenCalledTimes(1)
    expect(ta.readOnly).toBe(false)
  })

  it('stops dictation at once when Send is pressed while listening (#79)', () => {
    const form = document.createElement('form')
    form.addEventListener('submit', e => e.preventDefault())
    form.appendChild(ta)
    document.body.appendChild(form)
    ta.value = ''
    const { rerender } = render(<DictationButton inputRef={{ current: ta }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }))
    hook.state = 'recording'
    rerender(<DictationButton inputRef={{ current: ta }} />)
    act(() => hook.options?.onText('ship it', false))

    fireEvent.submit(form)

    expect(hook.cancel).toHaveBeenCalledTimes(1)
    expect(ta.readOnly).toBe(false)
    expect(ta.value).toBe('ship it') // the send itself reads the text
    act(() => hook.options?.onText('ship it now', true))
    expect(ta.value).toBe('ship it')
    form.remove()
  })
})
