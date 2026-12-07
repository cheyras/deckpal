// Aspect-ratio card-art box. Geometry is fixed before any byte arrives
// (no layout shift).
//
// Offline honesty (wiki: Frontend-Research §C.5): art the user hasn't viewed isn't cached, so
// the request fails offline. On error we hide the <img> so the tertiary box reads
// as the intended skeleton — a broken-image glyph would be the wrong story.
//
// TWO SOURCES, IN ORDER (see lib/cardArt.ts for the measurements that forced this):
//
//   1. the public object URL, addressed DIRECTLY — one request, straight to the
//      CDN, no serverless function and no redirect in the path;
//   2. `/deckpal/images/…`, the image tier, on any failure — which is what fills
//      the bucket for a cold asset and answers the placeholder for one upstream
//      genuinely has no art for.
//
// BLUR-UP (2026-12-06, the owner's "never a pop from nothing"). Before the real
// art, every card paints its `micro` tier — 24 px wide, ~0.3 KB, made on request
// from the stored `low` and cached by the CDN (@deckpal/storage DERIVED_TIERS) —
// scaled up under a heavy blur. The real image then fades in over it, so a tile
// goes grey → colour-blurred → sharp instead of grey → sudden card. Reduced
// motion keeps the placeholder (it is not motion) and drops only the fade.
// Art already in the browser's cache paints at once with no fade at all.
//
// MINI. The `mini` tier (150 px) is offered in the srcset, so wherever a caller
// renders a card small AND says so through `sizes` (scanner review rows, Deck-E
// chat cards, pickers), the browser fetches ~5 KB instead of the 245 px `low`.
//
// Both tiers are cloud-only (derivedArtUrl is null on self-host), where this
// renders exactly as it did before they existed.
import { useEffect, useState, type CSSProperties } from 'react'
import { MINI_ART_WIDTH, derivedArtUrl, directArtUrl } from '../lib/cardArt'
import { CARD_ASPECT_RATIO_CSS, CARD_RADIUS_CSS } from '../lib/cardGeometry'

// The grid's own rendered width (UI-SPEC measurement): a tile is 208px at
// `nav:` and up, 45vw of the mobile column below it. This is a real hint for
// a GRID tile — it is wrong for any caller rendering the art larger (the
// card-detail hero, previously stuck with this same value: UXC-03 stretched
// the 245px thumbnail to 396px and read as blurry on any 1x desktop screen).
const GRID_SIZES = '(min-width: 1068px) 208px, 45vw'

/** How long the real art takes to dissolve in over its placeholder. */
const FADE_MS = 420

/**
 * The art itself, absolutely filling its positioned parent: the blurred `micro`
 * underneath, the real image fading in on top. Shared by CardImage (the card-
 * shaped box) and ArtFill (a caller's own box, e.g. the /lists cover mosaic).
 */
function ArtLayers({
  low,
  high,
  alt,
  eager,
  sizes,
  borderRadius,
  objectPosition,
}: {
  low: string
  high: string
  alt: string
  eager: boolean
  sizes: string
  borderRadius?: string
  objectPosition?: string
}) {
  const direct = directArtUrl(low)
  const directHigh = directArtUrl(high)
  const micro = derivedArtUrl(low, 'micro')
  const mini = derivedArtUrl(low, 'mini')

  // 0 = direct object URL, 1 = the image tier, 2 = give up and show the skeleton.
  // Starts at 1 when there is no object tier at all (self-host).
  const [step, setStep] = useState(direct ? 0 : 1)
  // A mini that failed (its `low` not stored yet) is dropped from the srcset
  // rather than counted as a failure of the art: the next attempt takes `low`.
  const [miniOk, setMiniOk] = useState(true)
  // 'wait' until the real art decodes; 'instant' when it was already cached at
  // mount (no fade: a cached card must not shimmer every time it remounts);
  // 'fade' when it arrived while we watched.
  const [shown, setShown] = useState<'wait' | 'instant' | 'fade'>('wait')
  const [microOk, setMicroOk] = useState(true)
  // The placeholder is unmounted once the fade has finished: fifty blurred
  // layers left under finished tiles are paint work for nothing on scroll.
  const [settled, setSettled] = useState(false)

  // Derived-state reset: the same element can be handed a different card (the
  // grid virtualiser recycles rows). Without this a card that fell back to the
  // proxy would keep the next card on the slow path — or worse, stay hidden.
  const [seen, setSeen] = useState(low)
  if (seen !== low) {
    setSeen(low)
    setStep(direct ? 0 : 1)
    setMiniOk(true)
    setShown('wait')
    setMicroOk(true)
    setSettled(false)
  }

  useEffect(() => {
    if (shown === 'wait') return
    if (shown === 'instant') {
      setSettled(true)
      return
    }
    const t = window.setTimeout(() => setSettled(true), FADE_MS + 80)
    return () => window.clearTimeout(t)
  }, [shown])

  const src = step === 0 ? direct : low
  const lowSrc = step === 0 ? direct : low
  const highSrc = step === 0 ? (directHigh ?? high) : high
  // A caller that passes no `high` (ArtFill's mosaic cells) caps the art at
  // `low`: no 600w candidate, so a 3x phone never pulls 60 KB into a 90 px cell.
  const srcSet = [mini && miniOk ? `${mini} ${MINI_ART_WIDTH}w` : null, `${lowSrc} 245w`, high !== low ? `${highSrc} 600w` : null]
    .filter(Boolean)
    .join(', ')

  const fit: CSSProperties = { borderRadius, objectPosition }

  return (
    <>
      {micro && microOk && !settled && step < 2 && (
        <img
          data-micro=""
          src={micro}
          alt=""
          aria-hidden="true"
          decoding="async"
          // Never lazy: it is the thing that makes the wait look intentional, and
          // at ~0.3 KB there is nothing to save by deferring it.
          loading="eager"
          onLoad={(e) => e.currentTarget.setAttribute('data-ready', '')}
          onError={() => setMicroOk(false)}
          className="card-art-micro"
          style={fit}
        />
      )}
      {step < 2 && src && (
        <img
          // Keyed by the step so swapping source families is a fresh element
          // rather than a mutated src the browser may or may not re-request.
          key={`${step}-${miniOk ? 1 : 0}`}
          ref={(el) => {
            // Already decoded (memory/disk cache): show it this frame, no fade.
            if (el && shown === 'wait' && el.complete && el.naturalWidth > 0) setShown('instant')
          }}
          src={src}
          srcSet={srcSet}
          sizes={sizes}
          alt={alt}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          // CORS-readable, so the service worker stores a real response instead of
          // an opaque one. Opaque entries are padded by the browser against the
          // origin's storage quota, which is what made the 2000-entry image cache
          // hit `purgeOnQuotaError` and drop everything it had (see src/sw.ts).
          {...(step === 0 ? { crossOrigin: 'anonymous' as const } : {})}
          onLoad={() => setShown((s) => (s === 'wait' ? 'fade' : s))}
          onError={(e) => {
            if (mini && miniOk && e.currentTarget.currentSrc.endsWith('/mini.webp')) setMiniOk(false)
            else setStep((s) => s + 1)
          }}
          {...(eager ? { fetchPriority: 'high' as const } : {})}
          data-shown={shown === 'wait' ? undefined : shown}
          className="card-art-img absolute inset-0 h-full w-full object-cover"
          style={fit}
        />
      )}
    </>
  )
}

export function CardImage({
  low,
  high,
  alt,
  eager = false,
  className = '',
  // A NUMBER is treated as pixels — for callers that deliberately pin a compact
  // radius (Deck-E screen thumbnails, approval previews). The DEFAULT is the
  // physical-card percentage, so the corner scales with the rendered width and
  // a thumbnail keeps the same SHAPE as a detail view rather than the same
  // pixel radius. A STRING is applied verbatim to `border-radius`.
  radius = CARD_RADIUS_CSS,
  // The `sizes` hint MUST match the caller's actual rendered width, or the
  // browser picks the wrong srcSet candidate for the viewport it thinks it's
  // filling — a caller rendering wider than a grid tile (the card-detail hero)
  // must pass its own, and a caller rendering SMALLER should too, because that
  // is what lets the browser take the 150 px `mini` instead of `low`. Defaults
  // to the grid's own value so every existing grid caller is unaffected.
  sizes = GRID_SIZES,
}: {
  low: string
  high: string
  alt: string
  eager?: boolean
  className?: string
  radius?: number | string
  sizes?: string
}) {
  const borderRadius = typeof radius === 'number' ? `${radius}px` : radius
  return (
    <div
      className={`px-card-art relative w-full overflow-hidden bg-surface-tertiary ${className}`}
      style={{ aspectRatio: CARD_ASPECT_RATIO_CSS, borderRadius }}
    >
      <ArtLayers low={low} high={high} alt={alt} eager={eager} sizes={sizes} borderRadius={borderRadius} />
    </div>
  )
}

/**
 * Card art filling a box the CALLER sizes and positions (it must be
 * `position: relative` and clip its overflow) — for crops that are not card-
 * shaped, like the /lists cover mosaic. Same sources, same blur-up, same mini.
 * Leave `high` out to cap the art at `low` (the mosaic does: that is the tier
 * it has always drawn, and 600 px of art in a 90 px cell is wasted bytes).
 */
export function ArtFill({
  low,
  high,
  alt = '',
  sizes,
  objectPosition,
  eager = false,
}: {
  low: string
  high?: string
  alt?: string
  sizes: string
  objectPosition?: string
  eager?: boolean
}) {
  return <ArtLayers low={low} high={high ?? low} alt={alt} eager={eager} sizes={sizes} objectPosition={objectPosition} />
}
