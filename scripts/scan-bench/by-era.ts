/**
 * THE ENERGY BENCH BY ERA CLASS (2026-12-05 scanner round, WI-5c): one or more
 * bench run JSONs over `energy-synth`, split by the era class of the TRUTH
 * printing's set (`energy-eras.data.json`, WI-5a), corrected by eye where the
 * audit's `byEye` says so (class X: the deployed art is a placeholder).
 *
 *   node --import tsx scripts/scan-bench/by-era.ts <run.json> [<run.json> ...]
 *
 * Per class: rows, AUTO-ID (confident and right), WRONG (confident and wrong),
 * WRONG-TYPE (a confident answer or a named family of ANOTHER energy type than
 * the truth's), NAMED-OPEN (a family named, the truth in it), needs-you.
 * A run made before the open state existed has no open rows; its WRONG-TYPE
 * counts confident answers only.
 */
import fs from 'node:fs'

interface Row {
  kind: string
  truth: string[]
  correct: boolean | null
  cardId: string | null
  open?: { kind: string; label: string } | null
  openRight?: boolean | null
}

const eras = JSON.parse(fs.readFileSync(new URL('./energy-eras.data.json', import.meta.url), 'utf8')) as {
  cards: Record<string, { class: 'A' | 'B' | 'C'; eye?: 'A' | 'B' | 'C' | 'X' | null; type: string }>
}
/** The class after the by-eye spot check (`byEye`), else the OCR's. X: placeholder art. */
const classOf = (id: string) => eras.cards[id]!.eye ?? eras.cards[id]!.class
const typeOf = (id: string | null) => (id ? (eras.cards[id]?.type ?? null) : null)

const runs = process.argv.slice(2)
if (runs.length === 0) throw new Error('usage: by-era.ts <run.json> [...]')

const head = '| run | class | rows | AUTO-ID | WRONG | WRONG-TYPE | NAMED-OPEN | needs-you |'
console.log(head)
console.log('|---|---|---:|---:|---:|---:|---:|---:|')
for (const file of runs) {
  const run = JSON.parse(fs.readFileSync(file, 'utf8')) as { label: string; rows: Row[] }
  const cards = run.rows.filter((r) => r.kind === 'card' && eras.cards[r.truth[0]!])
  for (const cls of ['A', 'B', 'C', 'X', 'all'] as const) {
    const rs = cls === 'all' ? cards : cards.filter((r) => classOf(r.truth[0]!) === cls)
    const truthType = (r: Row) => typeOf(r.truth[0]!)
    const auto = rs.filter((r) => r.correct === true).length
    const wrong = rs.filter((r) => r.correct === false)
    const wrongType =
      wrong.filter((r) => typeOf(r.cardId) !== truthType(r)).length +
      rs.filter((r) => r.correct === null && r.open && r.openRight === false).length
    const named = rs.filter((r) => r.correct === null && r.open && r.openRight).length
    const needs = rs.filter((r) => r.correct === null && !r.open).length
    console.log(`| ${run.label} | ${cls} | ${rs.length} | ${auto} | ${wrong.length} | ${wrongType} | ${named} | ${needs} |`)
  }
}
