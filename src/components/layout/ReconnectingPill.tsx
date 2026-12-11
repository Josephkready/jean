import { useEffect, useState } from 'react'
import { Loader2 } from '@/components/icons/reicon'

/** Most reconnects after a resume end before this, and then nothing shows. */
export const RECONNECTING_PILL_DELAY_MS = 1500

/**
 * A small "Reconnecting" sign at the top of the screen. Web access keeps the
 * last data usable under it instead of covering the app with a full-screen
 * loading screen; commands sent meanwhile queue until the socket is back.
 *
 * Adapted from upstream coollabsio/jean 6e89e843.
 */
export function ReconnectingPill() {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), RECONNECTING_PILL_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  if (!visible) return null

  return (
    // z-[120] sits above dialogs and the session modal, as the overlay did.
    <div
      className="pointer-events-none fixed inset-x-0 z-[120] flex justify-center px-4 font-sans"
      style={{ top: 'calc(env(safe-area-inset-top) + 8px)' }}
    >
      <div
        role="status"
        data-testid="reconnecting-pill"
        data-reconnecting-pill
        className="flex max-w-full items-center gap-2 rounded-full border bg-popover/95 px-3 py-1.5 text-xs text-popover-foreground shadow-md backdrop-blur"
      >
        <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        <span className="truncate">Reconnecting…</span>
      </div>
    </div>
  )
}

/** Shows the pill only for web access while reconnecting or checking. */
export function WebConnectionIndicator({
  webBackend,
  reconnecting,
  checking,
}: {
  webBackend: boolean
  reconnecting: boolean
  checking: boolean
}) {
  if (!webBackend || !(reconnecting || checking)) return null
  return <ReconnectingPill />
}
