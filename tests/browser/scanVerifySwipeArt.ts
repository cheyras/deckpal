// Card-like test art for the swipe-review fixture (scanVerifySwipeFixture.tsx).
// Not a real card and not anyone's artwork: a layout with the landmarks the
// callout depends on, the collector number printed where each era prints it.
//
//   modern   Sun & Moon onward: regulation mark, set badge and NNN/NNN along
//            the bottom-left (compare.ts CATALOG_NUMBER_REGION.left).
//   vintage  Before 2017: NN/NNN alone in the bottom-right corner.
//
// `catalog` is the card edge to edge, crisp. `capture` is what rectify.ts hands
// the scanner: the card warped into 480×670 with a 5 % margin of table around
// it (CAPTURE_MARGIN), a little off square, a little soft, with a glare.

export interface CardArt {
  name: string
  hp: number
  /** Hue of the card's type colour. */
  hue: number
  era: 'modern' | 'vintage'
  /** Modern only: the set badge as printed beside the number (`SVI EN`). */
  badge?: string
  /** The collector number as printed (`063/198`, `4/102`). */
  number: string
  /** Modern only: the regulation mark. */
  mark?: string
}

const W = 630
const H = 880

function cardBody(a: CardArt): string {
  const type = `hsl(${a.hue} 62% 52%)`
  const pale = `hsl(${a.hue} 45% 86%)`
  const lines = (y: number) =>
    [0, 1, 2].map((i) => `<rect x="60" y="${y + i * 22}" width="${i === 2 ? 300 : 500}" height="9" rx="4" fill="#00000030"/>`).join('')
  const common = `
    <rect width="${W}" height="${H}" rx="26" fill="${a.era === 'vintage' ? '#f2cf3a' : '#d9d6cf'}"/>
    <rect x="20" y="20" width="${W - 40}" height="${H - 40}" rx="16" fill="${pale}"/>
    <text x="50" y="76" font-family="Arial, sans-serif" font-size="40" font-weight="700" fill="#1a1a1a">${a.name}</text>
    <text x="${W - 50}" y="76" text-anchor="end" font-family="Arial, sans-serif" font-size="30" font-weight="700" fill="#b3261e">HP ${a.hp}</text>
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${a.hue} 70% 70%)"/><stop offset="1" stop-color="hsl(${(a.hue + 40) % 360} 55% 38%)"/></linearGradient></defs>
    <rect x="46" y="98" width="${W - 92}" height="368" fill="url(#g)" stroke="${a.era === 'vintage' ? '#b9b9b9' : '#8a7f62'}" stroke-width="8"/>
    <circle cx="${W / 2}" cy="290" r="110" fill="${type}"/><circle cx="${W / 2 - 38}" cy="262" r="16" fill="#1a1a1a"/><circle cx="${W / 2 + 38}" cy="262" r="16" fill="#1a1a1a"/>
    <text x="56" y="540" font-family="Arial, sans-serif" font-size="30" font-weight="700" fill="#1a1a1a">Quick Attack</text>
    <text x="${W - 56}" y="540" text-anchor="end" font-family="Arial, sans-serif" font-size="32" font-weight="700" fill="#1a1a1a">30</text>
    ${lines(560)}
    <text x="56" y="660" font-family="Arial, sans-serif" font-size="30" font-weight="700" fill="#1a1a1a">Tail Whip</text>
    ${lines(680)}
    <rect x="46" y="760" width="${W - 92}" height="2" fill="#00000040"/>`
  if (a.era === 'vintage') {
    return `${common}
    <text x="56" y="848" font-family="Arial, sans-serif" font-size="13" fill="#333">Illus. A. Test</text>
    <text x="${W - 66}" y="850" text-anchor="end" font-family="Arial, sans-serif" font-size="15" font-weight="700" fill="#1a1a1a">${a.number}</text>
    <text x="${W - 44}" y="851" text-anchor="end" font-family="Arial, sans-serif" font-size="16" fill="#1a1a1a">★</text>`
  }
  return `${common}
    <text x="56" y="800" font-family="Arial, sans-serif" font-size="13" fill="#333">Illus. A. Test</text>
    <rect x="40" y="829" width="17" height="20" rx="3" fill="#fff" stroke="#1a1a1a" stroke-width="1.5"/>
    <text x="48.5" y="844" text-anchor="middle" font-family="Arial, sans-serif" font-size="14" font-weight="700" fill="#1a1a1a">${a.mark ?? 'G'}</text>
    <text x="63" y="844" font-family="Arial, sans-serif" font-size="14" font-weight="700" fill="#1a1a1a">${a.badge ?? ''} ${a.number}</text>
    <circle cx="200" cy="839" r="4.5" fill="#1a1a1a"/>
    <text x="${W - 50}" y="846" text-anchor="end" font-family="Arial, sans-serif" font-size="12" fill="#555">©2026 Fixture Co.</text>`
}

/**
 * An SVG document: the card as a catalog image, or as a rectified capture.
 * `sideways`: the card was lying a quarter turn anticlockwise, so rectify.ts
 * (which assumes upright) warped it sideways into the portrait frame.
 */
export function cardArt(a: CardArt, kind: 'catalog' | 'capture', tiltDeg = 0, sideways = false): string {
  if (kind === 'catalog') return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${cardBody(a)}</svg>`
  const cw = 480
  const ch = 670
  const m = 0.05 / 1.1 // CAPTURE_MARGIN 5 % a side, in the output's frame
  const sx = (cw * (1 - 2 * m)) / W
  const sy = (ch * (1 - 2 * m)) / H
  const iw = cw * (1 - 2 * m)
  const ih = ch * (1 - 2 * m)
  // Scale the card to the frame's swapped sides, turn it a quarter anticlockwise,
  // and put it back in the frame.
  const place = sideways
    ? `translate(${cw * m + 2} ${ch * m + ih + 3}) rotate(-90) scale(${ih / W} ${iw / H})`
    : `translate(${cw * m + 2} ${ch * m + 5}) scale(${sx} ${sy})`
  // A quad a few pixels off: the card sits a little low and turned.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">
    <defs>
      <filter id="soft"><feGaussianBlur stdDeviation="0.7"/><feColorMatrix type="matrix" values="0.92 0.04 0 0 0.02  0.03 0.9 0.03 0 0.02  0 0.05 0.85 0 0.04  0 0 0 1 0"/></filter>
      <radialGradient id="glare" cx="0.7" cy="0.25" r="0.5"><stop offset="0" stop-color="#fff" stop-opacity="0.35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
      <pattern id="wood" width="40" height="12" patternUnits="userSpaceOnUse"><rect width="40" height="12" fill="#4a3a2c"/><rect y="5" width="40" height="2" fill="#3e3024"/></pattern>
    </defs>
    <rect width="${cw}" height="${ch}" fill="url(#wood)"/>
    <g filter="url(#soft)" transform="rotate(${tiltDeg} ${cw / 2} ${ch / 2}) ${place}">${cardBody(a)}</g>
    <rect width="${cw}" height="${ch}" fill="url(#glare)"/>
  </svg>`
}
