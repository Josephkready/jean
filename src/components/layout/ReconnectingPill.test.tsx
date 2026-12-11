import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RECONNECTING_PILL_DELAY_MS,
  ReconnectingPill,
  WebConnectionIndicator,
} from './ReconnectingPill'

// Issue #75: a reconnect after the PWA resumes must not cover the app.
describe('ReconnectingPill', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shows nothing for a quick reconnect', () => {
    const { unmount } = render(<ReconnectingPill />)
    act(() => vi.advanceTimersByTime(RECONNECTING_PILL_DELAY_MS - 1))
    expect(screen.queryByTestId('reconnecting-pill')).toBeNull()
    unmount()
  })

  it('shows a small status after the delay without blocking the page', () => {
    render(<ReconnectingPill />)
    act(() => vi.advanceTimersByTime(RECONNECTING_PILL_DELAY_MS))
    const pill = screen.getByTestId('reconnecting-pill')
    expect(pill.textContent).toContain('Reconnecting')
    // The wrapper lets taps reach the app underneath.
    expect(pill.parentElement?.className).toContain('pointer-events-none')
  })

  describe('WebConnectionIndicator', () => {
    const shown = () => {
      act(() => vi.advanceTimersByTime(RECONNECTING_PILL_DELAY_MS))
      return screen.queryByTestId('reconnecting-pill') !== null
    }

    it('renders nothing outside web access or when connected', () => {
      const { rerender } = render(
        <WebConnectionIndicator webBackend={false} reconnecting checking />
      )
      expect(shown()).toBe(false)
      rerender(
        <WebConnectionIndicator
          webBackend
          reconnecting={false}
          checking={false}
        />
      )
      expect(shown()).toBe(false)
    })

    it('shows the pill after the delay while reconnecting', () => {
      render(
        <WebConnectionIndicator webBackend reconnecting checking={false} />
      )
      expect(screen.queryByTestId('reconnecting-pill')).toBeNull()
      expect(shown()).toBe(true)
    })

    it('shows the pill after the delay while checking the connection', () => {
      render(
        <WebConnectionIndicator webBackend reconnecting={false} checking />
      )
      expect(shown()).toBe(true)
    })
  })
})
