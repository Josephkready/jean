import { memo, useCallback, useRef } from 'react'
import { Loader2, Mic, Square } from '@/components/icons/reicon'
import { toast } from 'sonner'
import { composeDictation } from '@/lib/dictation'
import { cn } from '@/lib/utils'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useDictation } from './hooks/useDictation'

/** Set a React-managed textarea's value and fire `input`, so ChatInput's
 * onChange runs: it updates its value ref, the saved draft, the Send button
 * state and the auto-resize, exactly as if the user had typed. */
function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value'
  )?.set
  if (setter) setter.call(el, value)
  else el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

interface DictationButtonProps {
  inputRef: React.RefObject<HTMLTextAreaElement | null>
  className?: string
}

/**
 * Mic button for the chat input. Tap to talk, tap again to stop. The text
 * appears in the input while you speak (words may still change until they
 * are confirmed), and stays there to edit before you send.
 */
export const DictationButton = memo(function DictationButton({
  inputRef,
  className,
}: DictationButtonProps) {
  // The text around the cursor when dictation started; dictated text goes
  // between the two.
  const baseRef = useRef<{ before: string; after: string } | null>(null)

  const handleText = useCallback(
    (text: string, done: boolean) => {
      const el = inputRef.current
      const base = baseRef.current
      if (!el || !base) return
      const { value, caret } = composeDictation(base.before, text, base.after)
      setTextareaValue(el, value)
      el.setSelectionRange(caret, caret)
      el.scrollTop = el.scrollHeight
      if (done) {
        baseRef.current = null
        el.readOnly = false
        el.focus()
      }
    },
    [inputRef]
  )

  const handleError = useCallback(
    (message: string) => {
      baseRef.current = null
      if (inputRef.current) inputRef.current.readOnly = false
      toast.error(`Dictation failed: ${message}`)
    },
    [inputRef]
  )

  const { state, start, stop } = useDictation({
    onText: handleText,
    onError: handleError,
  })

  const handleClick = useCallback(() => {
    if (state === 'recording' || state === 'starting') {
      if (state === 'starting') {
        // Cancelled before any audio was sent: nothing will be written.
        baseRef.current = null
        if (inputRef.current) inputRef.current.readOnly = false
      }
      stop()
      return
    }
    if (state !== 'idle') return
    const el = inputRef.current
    if (!el) return
    const startPos = el.selectionStart ?? el.value.length
    const endPos = el.selectionEnd ?? startPos
    baseRef.current = {
      before: el.value.slice(0, startPos),
      after: el.value.slice(endPos),
    }
    // Typing while the text streams in would be overwritten by the next
    // update, so the input is read-only until dictation ends.
    el.readOnly = true
    void start()
  }, [inputRef, start, state, stop])

  const listening = state === 'recording' || state === 'starting'
  const label = listening
    ? 'Stop dictation'
    : state === 'finishing'
      ? 'Finishing dictation'
      : 'Dictate'

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={listening}
          disabled={state === 'finishing'}
          onClick={handleClick}
          className={cn(
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:pointer-events-none',
            listening
              ? 'bg-destructive text-white animate-pulse'
              : 'text-muted-foreground hover:bg-muted/80 hover:text-foreground',
            className
          )}
        >
          {state === 'finishing' ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : listening ? (
            <Square className="h-3.5 w-3.5" />
          ) : (
            <Mic className="h-4 w-4" />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
})
