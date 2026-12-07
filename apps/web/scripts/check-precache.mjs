/**
 * Four build gates on runtime and 3D character assets, plus permission-gated
 * dev/owner routes.
 *
 * ONE: fail the build if the service worker would precache the 3D character.
 *
 * The PWA precache is EAGER: `globPatterns` matches every `**\/*.js`, so anything
 * it lists is downloaded by every visitor on first load whether they can reach
 * it or not. `/dev/decke` ships to production but is owner-only, and its chunk
 * is ~945 kB of three.js plus 5.6 MB of assets. Exactly this already happened
 * once — the route was dev-only, unreachable, and precached anyway.
 *
 * `vite.config.ts` excludes it by NAME (`assets/Decke-*.js`), and a name is a
 * fragile thing to depend on: rename the route file, or add a second lazy route
 * that imports three, and rollup emits a shared chunk under a different name
 * that silently walks back into the manifest. So this checks the CONTENT
 * instead — if a precached script contains three.js, the exclusion has stopped
 * working, whatever the file is called.
 *
 * TWO: fail the build if a character asset or an upcoming-set announcement logo
 * referenced by a literal path is not in the output at all. `.gitignore` carries a blanket `**\/*.webp` for the
 * fetched card-image cache, and it swallowed the card back: `git add -A`
 * reported nothing, the commit looked complete, the LOCAL build worked because
 * the file was still on disk, and it 404'd only in production. A build from a
 * fresh clone — which is what CI and Vercel both are — would have had the file
 * missing from `dist` and said nothing, because nothing was looking.
 *
 * THREE: fail the build if `index.html` puts the 3D character on the critical
 * path. Gate ONE guards the service worker's door and guarded it well; issue #75
 * was the same 1.2 MB walking in through the other one. `character/decke/
 * cardSource.ts` imported nothing but `lib/api`, but it LIVED in the directory
 * that `vite.config.ts`'s chunk group selects on, and `character/host/chat/
 * useCardArt.ts` imported it statically. That one edge made the character chunk
 * a static import of the ENTRY chunk, so Vite wrote a `<link rel="modulepreload">`
 * for it into `index.html` — 361 kB gzipped of three.js fetched at high priority,
 * ahead of first paint, by every visitor including signed-out ones who cannot
 * open the route at all. Measured on production: 6.3 s to first content on a
 * throttled cold load, against 0.3 s once cached. The reporter called it "a blank
 * gray screen that wouldn't load for a while."
 *
 * So: anything `index.html` references directly — the entry `<script>` and every
 * `modulepreload` beside it — is fetched before the app can render, and must not
 * contain three.js. Same content check as gate ONE, different door. A `name`-
 * based rule would not have caught this one either, which is the whole lesson:
 * the payload was correctly named, correctly excluded from precache, and on the
 * critical path anyway.
 *
 * These are the same check from three directions: the first says an asset must
 * not ship to everyone via the service worker, the third says it must not ship to
 * everyone via the document, and the second says it must actually ship.
 *
 * FOUR: fail the build if a permission-gated dev/owner route's chunk is in the
 * precache manifest. `/design`, `/dev/chat-ui`, `/dev/decke-compare`,
 * `/dev/scan-harness`, `/dev/quad-labeler` and `/dev/quad-harvest` are all
 * `requireCapability()`-gated in `main.tsx` — closed to everyone but a
 * permitted account, same as `/dev/decke` above — and were precached anyway
 * (PERF-04, 2026-09-26): 538.6 kB raw / 171.9 kB gzip, ~19% of the manifest,
 * fetched into every visitor's Cache Storage on first load for tooling almost
 * nobody can open. None of the six touch three.js, so gate ONE's content check
 * never saw them; `vite.config.ts`'s `globIgnores` excludes them by name now,
 * same convention as the character.
 *
 * A name is still a fragile thing to depend on — the header comment on gate ONE
 * explains why — and these six have no `WebGLRenderer`-style marker to fall
 * back on for a content check. So gate FOUR resolves each route from Vite's
 * build manifest (`dist/.vite/manifest.json`, written because `vite.config.ts`
 * sets `build.manifest: true`) BY SOURCE PATH instead: the one identifier that
 * does not change when Rollup renames or merges a chunk. A rename either makes
 * the manifest lookup fail (the route moved — update this file and
 * `globIgnores` together) or resolves to a new hashed name that this gate then
 * checks against the precache list directly, so drift fails the build instead
 * of shipping quietly.
 *
 *   node scripts/check-precache.mjs [distDir]
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const DIST = resolve(process.argv[2] || join(HERE, '..', 'dist'))
const SW = join(DIST, 'sw.js')

if (!existsSync(SW)) {
  console.error(`check-precache: no service worker at ${SW}`)
  process.exit(1)
}

const sw = readFileSync(SW, 'utf8')

// The injected manifest is a list of {url, revision} pairs. Pull the urls out
// without trying to parse the whole bundle.
const urls = [...sw.matchAll(/["']url["']\s*:\s*["']([^"']+)["']/g)].map((m) => m[1])
if (urls.length === 0) {
  console.error('check-precache: found no precache manifest entries — has the sw format changed?')
  process.exit(1)
}

/** Substrings that only appear in three.js. Cheap, and specific enough. */
const THREE_MARKERS = ['WebGLRenderer', 'PerspectiveCamera', 'BufferGeometry']

const problems = []

for (const url of urls) {
  const clean = url.replace(/^\//, '').split('?')[0]

  if (clean.startsWith('models/')) {
    problems.push(`${url} — character assets must never be precached`)
    continue
  }
  if (/^assets\/scan-harness-[^/]+\.html$/.test(clean)) {
    problems.push(`${url} — the permission-gated scan harness document must not be precached`)
    continue
  }
  if (clean.startsWith('assets/heic-to-')) {
    problems.push(`${url} — the labeler HEIC decoder must not be precached for every visitor`)
    continue
  }
  if (!clean.endsWith('.js')) continue

  const file = join(DIST, clean)
  if (!existsSync(file)) continue
  const body = readFileSync(file, 'utf8')
  const hit = THREE_MARKERS.find((m) => body.includes(m))
  if (hit) {
    const kb = Math.round(body.length / 1024)
    problems.push(
      `${url} (${kb} kB) contains three.js ("${hit}") — the character chunk has ` +
        `re-entered the precache. Check globIgnores in vite.config.ts; the chunk ` +
        `has probably been renamed or merged into a shared one.`,
    )
  }
}

if (problems.length) {
  console.error('\ncheck-precache FAILED:\n')
  for (const p of problems) console.error('  - ' + p)
  console.error(
    '\nEvery visitor would download this on first load, for a route only the ' +
      'owner can open.\n',
  )
  process.exit(1)
}

// ---- gate two: the assets the runtime asks for by name must exist ----------
//
// Read from the SOURCE rather than listed here, so adding an asset to the
// character cannot forget to add it to this check. Anything of the shape
// `'models/decke/<file>'` in the character's own directory counts.
const CHARACTER_SRC = join(HERE, '..', 'src', 'character', 'decke')
const referenced = new Set()
// Matched ANYWHERE in the text, not only inside a complete string literal: most
// of these are written as `${baseUrl}models/decke/decke.glb`, so a pattern that
// insisted on an opening quote would have found the one asset that happens not
// to be and missed the five that are.
const ASSET = /models\/decke\/[\w-]+\.[a-z0-9]+/gi
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__') walk(full)
      continue
    }
    if (!entry.name.endsWith('.ts')) continue
    for (const m of readFileSync(full, 'utf8').matchAll(ASSET)) referenced.add(m[0])
  }
}
if (existsSync(CHARACTER_SRC)) walk(CHARACTER_SRC)
// `.md` is documentation that ships beside the assets, not something fetched.
for (const r of [...referenced]) if (r.endsWith('.md')) referenced.delete(r)

// Announcement logos are bundled public assets too. Derive their paths from
// the actual metadata so a new announcement cannot bypass the build gate.
const ANNOUNCEMENT_SRC = join(HERE, '..', '..', 'api', 'src', 'upcomingSets.ts')
const LOGO_ASSET = /\blogoAssetPath\s*:\s*(['"])([^'"]+)\1/g
for (const match of readFileSync(ANNOUNCEMENT_SRC, 'utf8').matchAll(LOGO_ASSET)) {
  const asset = match[2]
  // The metadata uses local public paths; remote URLs are not build artifacts.
  if (!asset.startsWith('//') && !/^[a-z][a-z\d+.-]*:/i.test(asset)) referenced.add(asset)
}

// Bundled set logos — the official ones (`brand/`) and DeckPal's template logos
// (`set-logos/`, made by tools/set-logo-templates) — are named by literal path in
// `releasedSetAssets.ts`. Same trap as everything above: `**/*.webp` in both
// ignore files, a local build that passes because the file is on disk, a 404 in
// production. Read from the source so a new entry cannot skip the check.
const SET_LOGO_SRC = join(HERE, '..', 'src', 'lib', 'releasedSetAssets.ts')
const SET_LOGO_ASSET = /['"]\/((?:brand|set-logos)\/[\w.-]+\.webp)['"]/g
let setLogoCount = 0
for (const match of readFileSync(SET_LOGO_SRC, 'utf8').matchAll(SET_LOGO_ASSET)) {
  referenced.add(match[1])
  setLogoCount++
}
if (setLogoCount === 0) {
  console.error(`check-precache: found no bundled set-logo paths in ${SET_LOGO_SRC} — has the table's format changed?`)
  process.exit(1)
}

const missing = [...referenced].filter((rel) => !existsSync(join(DIST, rel.replace(/^\/+/, ''))))
if (missing.length) {
  console.error('\ncheck-precache FAILED: runtime assets are not in the build:\n')
  for (const m of missing) console.error(`  - ${m}`)
  console.error(
    '\nThe runtime asks for these by name, so a missing one is a 404 in ' +
      'production. Check both .gitignore and .vercelignore: each needs a narrow ' +
      'exception so the source asset is committed and included in the deployment upload.\n',
  )
  // SELF-DIAGNOSING, because the place this fires is a build log somebody else
  // owns. Saying "one of five is missing" and stopping there costs a round trip
  // through a human to find out which five and what was actually there.
  console.error(`  referenced (${referenced.size}): ${[...referenced].sort().join(', ')}`)
  const dir = join(DIST, 'models', 'decke')
  console.error(
    `  ${dir} contains: ` +
      (existsSync(dir) ? readdirSync(dir).sort().join(', ') || '(empty)' : '(no such directory)'),
  )
  console.error(`  dist root: ${existsSync(DIST) ? readdirSync(DIST).sort().join(', ') : '(missing)'}\n`)
  process.exit(1)
}

// ---- gate two (b): the generated deck-box art must be in the build ----------
//
// artAssets.ts finds the art with `import.meta.glob('./art/*.webp')`. A glob
// that matches nothing is not an error to Vite: it compiles to an empty object,
// the build is green, and every deck box draws its plain fallback. That is
// exactly what shipped in #411: .gitignore had the negation for art/*.webp but
// .vercelignore did not, so the Vercel upload had no art and production had
// none for a week. The provenance manifest (a .json, so it always uploads)
// lists every asset, so a missing one is named here, by id.
const DECK_ART_MANIFEST = join(HERE, '..', 'src', 'components', 'deckArt', 'art', 'MANIFEST.json')
{
  // Every OUTPUT file, not just every id: artUrl() asks for the screen's own
  // density (box-fire-a@1x.webp on a 1x screen), so one missing density is a
  // missing image for those screens even when the id's other files are there.
  const files = JSON.parse(readFileSync(DECK_ART_MANIFEST, 'utf8')).assets.flatMap((a) =>
    (a.outputs ?? []).map((o) => o.file),
  )
  const assetsDir = join(DIST, 'assets')
  const built = existsSync(assetsDir) ? readdirSync(assetsDir).filter((f) => f.endsWith('.webp')) : []
  // Vite emits box-fire-a@1x.webp as box-fire-a@1x-<hash>.webp.
  const missingArt = files.filter((file) => {
    const stem = file.replace(/\.webp$/, '')
    return !built.some((f) => f.startsWith(`${stem}-`) && !f.slice(stem.length + 1).includes('@'))
  })
  if (files.length === 0 || missingArt.length) {
    console.error('\ncheck-precache FAILED: generated deck-box art is not in the build:\n')
    console.error(`  missing ${missingArt.length} of ${files.length} files: ${missingArt.join(', ')}`)
    console.error(
      '\nThe art lives in apps/web/src/components/deckArt/art/*.webp. Both .gitignore and ' +
        '.vercelignore carry a blanket *.webp rule; each needs the negation for that directory, ' +
        'or the deploy has no art and every deck box is plain.\n',
    )
    process.exit(1)
  }
}

// ---- gate three: the document's critical path must not carry the character --
//
// Everything `index.html` names directly is fetched before the app can render:
// the entry `<script type="module">` and every `<link rel="modulepreload">` Vite
// emits beside it for the entry's STATIC imports. A dynamic import produces no
// such link, which is exactly why the character is supposed to be dynamic — so a
// modulepreload for it is the signal that some static edge crept back in.
const HTML = join(DIST, 'index.html')
if (!existsSync(HTML)) {
  console.error(`check-precache: no index.html at ${HTML}`)
  process.exit(1)
}
const html = readFileSync(HTML, 'utf8')
const critical = [
  ...html.matchAll(/<script[^>]+src=["']([^"']+)["']/g),
  ...html.matchAll(/<link[^>]+rel=["']modulepreload["'][^>]+href=["']([^"']+)["']/g),
  // Attribute order is not guaranteed; catch href-before-rel too.
  ...html.matchAll(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["']modulepreload["']/g),
].map((m) => m[1])

if (critical.length === 0) {
  console.error('check-precache: index.html references no scripts — has the build format changed?')
  process.exit(1)
}

const onCriticalPath = []
for (const ref of new Set(critical)) {
  if (!ref.endsWith('.js')) continue
  // `base` may be '/' or '/deckpal/'; resolve against dist by basename path.
  const rel = ref.replace(/^https?:\/\/[^/]+/, '').replace(/^\/+/, '')
  const file = existsSync(join(DIST, rel))
    ? join(DIST, rel)
    : join(DIST, 'assets', rel.split('/').pop())
  if (!existsSync(file)) continue
  const body = readFileSync(file, 'utf8')
  const hit = THREE_MARKERS.find((m) => body.includes(m))
  if (hit) {
    onCriticalPath.push(`${ref} (${Math.round(body.length / 1024)} kB) contains three.js ("${hit}")`)
  }
}

if (onCriticalPath.length) {
  console.error('\ncheck-precache FAILED: the 3D character is on the document critical path:\n')
  for (const p of onCriticalPath) console.error('  - ' + p)
  console.error(
    '\nindex.html fetches these before first paint, for every visitor, including\n' +
      'signed-out ones who cannot open the character at all (issue #75).\n' +
      '\nThis means something the ENTRY reaches statically now lands in the\n' +
      "character's chunk. The usual cause is a module that lives in\n" +
      '`src/character/decke/` — which `vite.config.ts` groups with three.js BY\n' +
      'DIRECTORY, not by what it imports — being imported statically from\n' +
      '`character/host/**` or a route. Find the static import and either make it\n' +
      'dynamic, or move the module out of `src/character/decke/` (see\n' +
      '`src/character/cardSource.ts`, which is out here for exactly this reason).\n',
  )
  process.exit(1)
}

// ---- gate four: permission-gated dev/owner routes must not re-enter the precache --
//
// See the FOUR paragraph in the header comment for the full reasoning. Short
// version: resolve each gated route by SOURCE PATH via Vite's build manifest,
// not by guessing its hashed output name, so a rename fails the build instead
// of silently walking the chunk back into the precache.
const GATED_ROUTES = [
  { route: '/design', permission: 'design.view', src: 'src/routes/design/DesignSystem.tsx' },
  { route: '/dev/chat-ui', permission: 'diagnostics.view', src: 'src/routes/dev/ChatUi.tsx' },
  { route: '/dev/decke-compare', permission: 'diagnostics.view', src: 'src/routes/dev/DeckeCompare.tsx' },
  { route: '/dev/scan-harness', permission: 'diagnostics.view', src: 'src/routes/dev/ScanHarness.tsx' },
  { route: '/dev/quad-labeler', permission: 'scanner.label', src: 'src/routes/dev/QuadLabeler.tsx' },
  { route: '/dev/quad-harvest', permission: 'scanner.label', src: 'src/routes/dev/QuadHarvest.tsx' },
]

const BUILD_MANIFEST = join(DIST, '.vite', 'manifest.json')
if (!existsSync(BUILD_MANIFEST)) {
  console.error(
    `check-precache: no build manifest at ${BUILD_MANIFEST} — is \`build.manifest: true\` still ` +
      'set in vite.config.ts? Gate FOUR (permission-gated routes vs. the precache) needs it to ' +
      'resolve each route by source path.',
  )
  process.exit(1)
}
const buildManifest = JSON.parse(readFileSync(BUILD_MANIFEST, 'utf8'))
const precached = new Set(urls.map((u) => u.replace(/^\//, '').split('?')[0]))

const gateFourProblems = []
for (const { route, permission, src } of GATED_ROUTES) {
  const entry = buildManifest[src]
  if (!entry) {
    gateFourProblems.push(
      `${src} (${route}) is not in the build manifest — the file was moved, renamed, or is no ` +
        `longer lazy-loaded from main.tsx. Update this list and the matching globIgnores ` +
        `pattern in vite.config.ts together.`,
    )
    continue
  }
  if (precached.has(entry.file)) {
    gateFourProblems.push(
      `${entry.file} (${route}, permission "${permission}") is in the precache manifest — a ` +
        `permission-gated route is shipping to every visitor again. Check globIgnores in ` +
        `vite.config.ts; the chunk has probably been renamed or merged into a shared one.`,
    )
  }
}

if (gateFourProblems.length) {
  console.error('\ncheck-precache FAILED: permission-gated dev/owner tooling is in the precache:\n')
  for (const p of gateFourProblems) console.error('  - ' + p)
  console.error(
    '\nEvery visitor would download this on first load, for a route only a permitted account ' +
      'can open.\n',
  )
  process.exit(1)
}

console.log(
  `check-precache: ${urls.length} entries, no character payload; ` +
    `${referenced.size} runtime asset(s) present; ` +
    `${new Set(critical).size} critical-path script(s) clean; ` +
    `${GATED_ROUTES.length} gated route(s) confirmed excluded. OK`,
)
