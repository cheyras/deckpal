// The description that used to sit under the page title (a full paragraph,
// permanently on screen) moved here — expanded, since it no longer has to
// fit in a single-viewport app screen that must never scroll at the page
// level. Reuses `Sheet`, the app's one overlay primitive, for the portal,
// scroll-lock, focus trap and Escape handling every other modal in the app
// already gets for free.
import { Sheet } from '../../components/ui/Sheet'
import { Icon } from '../../components/Icon'

export function HelpModal({ onClose, voice = false }: { onClose: () => void; voice?: boolean }) {
  return (
    <Sheet title="How scanning works" onClose={onClose} size="sm">
      <div className="flex flex-col gap-[16px] text-[14px] leading-[21px] text-text-body">
        <p>
          Point the camera at a card and hold it inside the frame — you don't need to line it up exactly. The moment a
          card sits steady, it captures itself: no shutter button, and no way to double-capture the same card by
          accident.
        </p>

        <section className="flex flex-col gap-[6px]">
          <h3 className="text-[13px] font-bold uppercase tracking-wide text-text-muted">1. Scan</h3>
          <p>
            Keep presenting cards — each capture drops into the tray under the camera, newest on the left. A grey
            clock means it is waiting its turn, a spinner that it is being identified, a green tick that it is done; an
            amber question mark needs you to say which card, and a blue mark needs a printing picked. Every scan is its
            own card, so two copies can be two different printings. Tap any card in the tray to fix it: pick the right
            card or printing, change the count, remove it, or flag it for review with the{' '}
            <Icon name="bug" size={13} className="inline-block align-[-2px]" /> report button.
          </p>
        </section>

        {voice && (
          <section className="flex flex-col gap-[6px]">
            <h3 className="flex items-center gap-[6px] text-[13px] font-bold uppercase tracking-wide text-text-muted">
              <Icon name="mic" size={13} /> Voice
            </h3>
            <p>
              Tap <b className="text-text-primary">Voice</b> and keep scanning. Say{' '}
              <b className="text-text-primary">“reverse holo”</b>, <b className="text-text-primary">“two of those”</b> or{' '}
              <b className="text-text-primary">“remove it”</b> about the card you just scanned, or name an earlier one:{' '}
              <b className="text-text-primary">“the Charizard is a holo”</b>. Each change waits a few seconds on its card
              — tap it away or say <b className="text-text-primary">“undo”</b>.
            </p>
          </section>
        )}

        <section className="flex flex-col gap-[6px]">
          <h3 className="text-[13px] font-bold uppercase tracking-wide text-text-muted">2. Verify</h3>
          <p>
            When you're done, tap <b className="text-text-primary">Verify</b>. The camera stops completely and your
            cards come up one at a time, in the order you scanned them: your photo beside the card it matched, with
            the printed number magnified on both so you can see they're the same card.
          </p>
          <p>
            Swipe right (or press{' '}
            <kbd className="rounded bg-surface-tertiary px-[5px] py-[1px] font-mono text-[12px]">→</kbd>) to confirm a
            card, or left (<kbd className="rounded bg-surface-tertiary px-[5px] py-[1px] font-mono text-[12px]">←</kbd>
            ) to change it — that opens the same picker the list uses, with search. You can also pick the printing,
            change how many, or remove the card right there. Prefer the whole batch at once? Switch to the{' '}
            <b className="text-text-primary">list</b>.
          </p>
        </section>

        <p className="text-text-muted">
          Nothing joins your collection until you tap <b className="text-text-primary">Add to collection</b> on the
          Verify screen — scanning and reviewing never write anything by themselves.
        </p>
      </div>
    </Sheet>
  )
}
