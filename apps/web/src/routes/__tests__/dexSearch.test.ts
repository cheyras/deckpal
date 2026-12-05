// The Pokédex index keeps generation / ownership / search in the URL so Back
// from a species returns to the filtered grid. Run: pnpm --filter deckpal-web test:collection
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { validateDexSearch, DEX_SEARCH_DEFAULTS } from '../dexSearch'

const read = (rel: string) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

test('a bare /pokedex is the National Dex, unfiltered', () => {
  assert.deepEqual(validateDexSearch({}), DEX_SEARCH_DEFAULTS)
  assert.deepEqual(DEX_SEARCH_DEFAULTS, { gen: 0, own: 'all', q: '' })
})

test('gen: 1-9 as the router parses it (a number) or quoted; anything else is All', () => {
  assert.equal(validateDexSearch({ gen: 7 }).gen, 7)
  assert.equal(validateDexSearch({ gen: '7' }).gen, 7)
  for (const bad of [10, -1, 1.5, 'x', '', null, true, [7], Number.NaN]) {
    assert.equal(validateDexSearch({ gen: bad }).gen, 0, String(bad))
  }
})

test('own and q are validated like the other catalog pages', () => {
  assert.equal(validateDexSearch({ own: 'captured' }).own, 'captured')
  assert.equal(validateDexSearch({ own: 'mine' }).own, 'all')
  assert.equal(validateDexSearch({ q: 'ro' }).q, 'ro')
  assert.equal(validateDexSearch({ q: 151 }).q, '151')
})

test('the /pokedex route validates its search and strips the defaults', () => {
  const main = read('../../main.tsx')
  const route = /const pokedexIndexRoute = createRoute\(\{[\s\S]*?\n\}\)/.exec(main)?.[0] ?? ''
  assert.ok(route.includes('validateSearch:') && route.includes('validateDexSearch('), route)
  assert.match(route, /stripSearchParams\(DEX_SEARCH_DEFAULTS\)/)
})

test('the page reads its filters from the URL, not component state', () => {
  const page = read('../PokedexIndex.tsx')
  assert.match(page, /useSearch\(\{ from: '\/pokedex' \}\)/)
  assert.doesNotMatch(page, /useState\(0\)\s*\n\s*const \[own, setOwn\]/)
})

test('the species back pill returns to the dex as it was left', async () => {
  const { rememberDexSearch, lastDexSearch } = await import('../dexSearch')
  assert.deepEqual(lastDexSearch(), DEX_SEARCH_DEFAULTS)
  rememberDexSearch({ gen: 7, own: 'all', q: 'ro' })
  assert.deepEqual(lastDexSearch(), { gen: 7, own: 'all', q: 'ro' })
  assert.match(read('../PokedexIndex.tsx'), /rememberDexSearch\(/)
  assert.match(read('../SpeciesDetail.tsx'), /<BackPill to="\/pokedex" search=\{lastDexSearch\(\)\} label="Pokédex" \/>/)
})
