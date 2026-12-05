// The router's default search parser JSON-parses every value, so a hand-typed
// or agent-written link carries `?q=151` as the NUMBER 151 (only links the app
// itself builds are quoted, `?q=%22151%22`). Run: pnpm --filter deckpal-web test:collection
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { text } from '../searchParams'
import { validateGlobalSearch } from '../globalSearch'
import { validateCardSearch } from '../setSearch'
import { validateListSearch } from '../listSearch'

test('text: strings pass through, numbers and booleans become their text', () => {
  assert.equal(text('pikachu', ''), 'pikachu')
  assert.equal(text(151, ''), '151')
  assert.equal(text(0, ''), '0')
  assert.equal(text(true, ''), 'true')
})

test('text: anything that was never text falls back', () => {
  assert.equal(text(undefined, ''), '')
  assert.equal(text(null, ''), '')
  assert.equal(text({ a: 1 }, ''), '')
  assert.equal(text([1], ''), '')
  assert.equal(text(Number.NaN, 'x'), 'x')
  assert.equal(text(Number.POSITIVE_INFINITY, 'x'), 'x')
})

test('global search keeps a numeric query from a plain link (/search?q=151)', () => {
  assert.equal(validateGlobalSearch({ q: 151 }).q, '151')
  assert.equal(validateGlobalSearch({ q: '151' }).q, '151')
  assert.equal(validateGlobalSearch({}).q, '')
})

test('set page keeps a numeric query and a numeric ?card= (Base Set numbers are "4", not "004")', () => {
  const s = validateCardSearch({ q: 25, card: 4 })
  assert.equal(s.q, '25')
  assert.equal(s.card, '4')
  assert.equal(validateCardSearch({}).card, undefined)
  assert.equal(validateCardSearch({ card: '' }).card, undefined)
})

test('list page keeps a numeric query; ?card= stays a string id', () => {
  const s = validateListSearch({ q: 151, card: 'base1-4' })
  assert.equal(s.q, '151')
  assert.equal(s.card, 'base1-4')
  assert.equal(validateListSearch({ card: 7 }).card, '7')
  assert.equal(validateListSearch({}).card, undefined)
})

test('pageToRecover: a page with rows, or page 1 with none, stays where it is', async () => {
  const { pageToRecover } = await import('../globalSearch')
  assert.equal(pageToRecover(1, 60, 4), null)
  assert.equal(pageToRecover(4, 51, 4), null)
  assert.equal(pageToRecover(1, 0, 0), null)
})

test('pageToRecover: an empty page past the end goes to the last page, or the first when the count is unknown', async () => {
  const { pageToRecover } = await import('../globalSearch')
  assert.equal(pageToRecover(999, 0, 4), 4)
  // Today's API reports total 0 / pageCount 0 for a page past the end.
  assert.equal(pageToRecover(999, 0, 0), 1)
  // Never a target that is itself the empty page (that would loop).
  assert.equal(pageToRecover(3, 0, 3), 1)
  assert.equal(pageToRecover(2, 0, 7), 1)
})

test('the list route strips default-valued params, so a list URL is just /lists/<id>', async () => {
  const fs = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const main = fs.readFileSync(fileURLToPath(new URL('../../main.tsx', import.meta.url)), 'utf8')
  const route = /const listDetailRoute = createRoute\(\{[\s\S]*?\n\}\)/.exec(main)?.[0] ?? ''
  assert.match(route, /stripSearchParams\(LIST_SEARCH_DEFAULTS\)/)
  // `card` is the open sheet, never a default: it must survive the strip.
  const { LIST_SEARCH_DEFAULTS } = await import('../listSearch')
  assert.ok(!('card' in LIST_SEARCH_DEFAULTS))
})

test('isTypingPatch: only a lone q change is typing', async () => {
  const { isTypingPatch } = await import('../searchParams')
  assert.equal(isTypingPatch({ q: 'pika' }), true)
  assert.equal(isTypingPatch({ q: '' }), true)
  assert.equal(isTypingPatch({ q: 'pika', sort: 'name' }), false)
  assert.equal(isTypingPatch({ sort: 'name' }), false)
  assert.equal(isTypingPatch({ page: 2 }), false)
  assert.equal(isTypingPatch({}), false)
})

test('the set, list and search pages replace the history entry while the box is typed in', async () => {
  const fs = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  for (const page of ['SetDetail', 'ListDetail', 'SearchResults']) {
    const src = fs.readFileSync(fileURLToPath(new URL(`../${page}.tsx`, import.meta.url)), 'utf8')
    assert.ok(src.includes('replace: isTypingPatch(p)'), `${page} must not push a history entry per typing pause`)
  }
})

test('a debounced search write merges into the CURRENT search, not the render that scheduled it', async () => {
  const fs = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const src = (page: string) => fs.readFileSync(fileURLToPath(new URL(`../${page}.tsx`, import.meta.url)), 'utf8')
  assert.match(src('PokedexIndex'), /navigate\(\{ search: \(\(prev: DexSearch\) => \(\{ \.\.\.prev, \.\.\.p \}\)\) as never/)
  assert.match(src('SearchResults'), /const merge = \(prev: GlobalSearch\): GlobalSearch =>/)
  assert.match(src('SearchResults'), /navigate\(\{ search: merge as never/)
})
