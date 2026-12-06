# scripts/scan-bench — the scan-ID benchmark

One question, measured the same way every time: **of real photos of real
cards, how many does the scanner name by itself, and how often is it wrong
when it does?**

It replays saved scanner crops through the shipping identification path —
the server's dHash (`apps/api/src/scan/phash.ts`), the device's OCR
(`apps/web/src/scan/ocr/pipeline.ts`), the image vector, the server's resolve
ladder (`apps/api/src/scan/resolve.ts`) and the client's identity reducer
(`apps/web/src/scan/ui/identity.ts`) — and scores what the thumbnail would have
done against ground truth. No database, no deployment, no scanner endpoint: the
catalogue, the art, the dHash index and the vector gallery are rebuilt locally.

## Headline numbers

| | meaning | direction |
|---|---|---|
| AUTO-ID | confident AND right, over real cards | up |
| WRONG | confident AND wrong, over confident answers | must stay ~1-2% |
| NEG-FALSE | confident on a non-card or a card back | 0 |
| picker top-5 | truth among a needs-you row's first 5 candidates | up |

## Data (outside git)

Everything lives under `~/deckpal-data/scan-bench/` (override:
`SCAN_BENCH_DIR`), because the datasets are the owner's photos.

| path | what | made by |
|---|---|---|
| `catalog.json` | 201 sets, 21,291 cards, from the deployed set pages | `catalog.mjs` |
| `art/images/en/<serie>/<set>/<localId>.low.webp` | catalogue art (TCGdex first, the card-art bucket for gaps) | `catalog.mjs` |
| `phash-index.json` | dHash of every card with art | `phash.ts --build` |
| `embed/<model>/` | gallery + query vectors, top-k per crop | `embed.py` |
| `datasets/<name>/manifest.jsonl` + `crops/` | real crops with ground truth; `datasets/INDEX.md` describes each | assembled from the owner's sessions |
| `runs/<label>.{md,json}` | one benchmark run | `bench.ts` |

A manifest row: `{ id, dataset, crop, cropFull, truth: [cardId…], kind:
card|negative|card-back|exclude, physicalId, issues, notes }`. `truth` lists
every printing that counts as right (more than one only for identical-art
printings the crop cannot separate).

## Running

```bash
node scripts/scan-bench/catalog.mjs                 # catalogue + art (resumable)
node --import tsx scripts/scan-bench/phash.ts --build
PY=~/deckpal-data/venvs/scanid/Scripts/python.exe   # torch + timm
$PY scripts/scan-bench/embed.py gallery             # zero-shot CLIP, as shipped
$PY scripts/scan-bench/embed.py queries
$PY scripts/scan-bench/embed.py score               # vector-only retrieval numbers
node --import tsx scripts/scan-bench/bench.ts --label <name>   # the whole path
node --import tsx scripts/scan-bench/bench.ts --ocr off        # as deckpal.app runs today
```

`bench.ts` caches OCR reads per crop (keyed by the crop bytes and the OCR
source), so ladder experiments rerun in seconds. `parity-phash.ts` checks the
local dHash index against what production returned for the same field crops.

## Owner quad photos → labelled crops

The labeler queue holds the owner's uploads waiting for a quad, mostly
whole-binder and wall photos. Three scripts turn them into candidate
benchmark rows. Everything they write goes under `~/deckpal-data/quad-queue/`
(override: `SCAN_QUEUE_DIR`), never into git. Every write is checked first, the
queue root and each file in it, because a child directory or file can itself be
a link back into the checkout. The check compares real paths, case-folded on
Windows (`queue_paths.py`, and `queue-guard.mjs` for `queue-pull.mjs`). Two
offline test files cover it: `$PY scripts/scan-bench/test_queue_tools.py` (the
guard, the page and duplicate-contour rules in `extract_cards.py`, the gate
inference) and `node --test scripts/scan-bench/__tests__/queue-guard.test.mjs`.

```bash
node scripts/scan-bench/queue-pull.mjs        # raw/<id>.jpg as the queue stores it (long edge <= 2048), as the QA account
$PY scripts/scan-bench/extract_cards.py --sheet   # cards/<photo>-<n>.jpg (480x670 + 5%) + cards.jsonl
$PY scripts/scan-bench/label_cards.py --model <fp32.onnx> --query-onnx <int8.onnx>   # cards-labelled.jsonl
```

1. **`queue-pull.mjs`** reads `GET /api/dev/scan-queue` and each photo, signed
   in from the gitignored `.qa-account` through `live.mjs`. Read-only,
   resumable, paced.
2. **`extract_cards.py`** proposes card-shaped quads (edges → contours → a
   4-point polygon near 63:88) and rectifies each from the original photo at the
   scanner's capture geometry. It only proposes; many candidates are frames,
   backs or sleeves.
3. **`label_cards.py`** embeds each crop with the production pairing (int8
   query × fp32 gallery from `embed/<model>/`) and tiers top-1 against the
   gate's MAIN tier: `decisive`, `plausible` or `junk` (a wide tier, where a
   model has one, is not applied). The gate is inferred from `--model`;
   `--model-id` is only needed when it cannot be, and a mismatch is refused.
   The fine-tuned model's gallery needs PR #288's `embed.py` (`.onnx` model
   support). On main, use the shipped CLIP: `--model timm:vit_base_patch32_clip_224.openai
   --query-onnx <clip int8.onnx>` (the int8 query model: `tools/embed-catalog/README.md`).
4. **Hand verification.** Look at a sample of the crops (decisive, plausible
   and junk alike) and write what each card really is, read from its set
   symbol and number strip, into `verify-truth.jsonl`: `{ crop, photo, tier,
   kind, truth: [cardId…], matcherCorrect, note }`.
5. **A separate bench root.** Turn the verified rows into a dataset
   (`datasets/<name>/manifest.jsonl` + `crops/`, the manifest shape above) under
   its own root, for example `~/deckpal-data/scan-bench-quad/`, holding
   `catalog.json` and `phash-index.json` (copies), `art/` and `cache/` (linked
   to the main root's), and `embed/<gallery tag>/gallery.npz` for each model
   (queries and top-k are written there by `embed.py queries`/`score` run with
   the same `SCAN_BENCH_DIR`), and run the full ladder against it with
   `SCAN_BENCH_DIR` pointing there. Keeping it apart leaves the main datasets
   and their run history untouched.

**`label_cards.py`'s tiers are pseudo-labels, not ground truth.** On the
300-crop verified sample (2026-10-10), about 11% of `decisive` rows (17 of 149
cards) named the wrong printing, nearly all vintage reprints with the same art
(Base Set vs Base Set 2, Legendary Collection, Celebrations Classic
Collection). Only rows that went through step 4 become benchmark labels.

## Leave-one-set-out: the scanner on a set the index has not seen

The owner's 2026-11-25 field test was of a set (me06) production had never
indexed. To replay that state, give the bench a root whose `phash-index.json`
and vector gallery lack the set, and name it in `SCAN_BENCH_UNINDEXED` so the
local port answers `unindexedNamesakes` as production would:

```bash
SCAN_BENCH_DIR=~/deckpal-data/scan-bench-loso SCAN_BENCH_UNINDEXED=me06   node --import tsx scripts/scan-bench/bench.ts --vectors <stale gallery tag> --label loso
```

The number to watch there is WRONG, which must be 0: an index that has not seen
a set must make the scanner ask, never name the nearest older printing.

## Synthetic captures: reproducing a mechanism (`synth.py`)

When a field failure has no capture on record (the 2026-11-27 White Flare
session: Energy Retrieval asked although the card prints `WHT 082/086`),
`synth.py` makes camera-like 480x670 captures of named cards from their
high-resolution catalogue art, so the shipping path can be replayed on them.
They go in a SEPARATE root, never beside the real-crop datasets:

```bash
S=~/deckpal-data/scan-bench-synth            # catalog.json + phash-index.json copied from the main root,
                                             # embed/deckpal-card-b32-v2.fp32/gallery.npz linked
# high-res art, one <cardId>.webp each (the deployed /deckpal/images/en/<serie>/<set>/<n>/high.webp)
$PY -I scripts/scan-bench/synth.py $S/art-high $S synth-wf-2026-11-27 --variants 8
SCAN_BENCH_DIR=$S $PY -I scripts/scan-bench/embed.py queries --model deckpal-card-b32-v2.fp32.onnx --query-onnx <deckpal-card-b32-v2.int8.onnx>
SCAN_BENCH_DIR=$S $PY -I scripts/scan-bench/embed.py score   --model deckpal-card-b32-v2.fp32.onnx --query-onnx <deckpal-card-b32-v2.int8.onnx>
SCAN_BENCH_DIR=$S node --import tsx scripts/scan-bench/bench.ts --label <name>
```

(`--model` only names the gallery directory there; the query model is the int8
ONNX file production embeds with.) The crops model blur, glare, exposure, a
colour cast, noise and the quad detector's corner error. They do not model foil,
sleeves, fingers, or a quad that lands inside the card, so their numbers show
whether a mechanism exists, not how often it fires.

## The strip re-read: more frames of one card (`--strip-frames`)

The device reads the number strip off later frames of the card it just took
when the capture's own read found no number pair, and believes only a pair two
frames agree on (`apps/web/src/scan/ui/stripReread.ts`, `ocr/stripVote.ts`).
The datasets hold one frame per capture, so `--strip-frames` says what stands
in for the later ones (`stripFrames.ts`):

```bash
node --import tsx scripts/scan-bench/bench.ts --strip-frames jitter:4:4 --label <name>   # re-warps of the crop, corners moved N(0, 4 px)
SCAN_BENCH_DIR=$S node --import tsx scripts/scan-bench/bench.ts --strip-frames siblings:4 --label <name>   # synth.py's other variants of the card
```

`jitter` frames share the capture's blur and glare, which makes them the hard
case for a vote (a misread can repeat) and understates the gain. `siblings`
are independent draws, an optimistic bound. Each run adds the OCR fields
themselves to the summary (number pair and set code, right / wrong / none,
before and after the vote). Real consecutive frames come from the video replay
(`video/README.md`, `--rereads` and `strip_vote.ts`).

## Basic energies by era (`energy-eras.ts`, `energy-synth`, `by-era.ts`)

Every basic energy printing (330, `energy-types.json`) as a synthetic dataset,
read the way the scanner reads it, and reported by what its strip prints
(2026-12-05, WI-5):

```bash
# the art: the deployed high.webp of each printing, public GET only (never in git)
$PY -I scripts/scan-bench/synth.py <art-high> $S energy-synth --variants 5 --seed 1205
SCAN_BENCH_DIR=$S $PY -I scripts/scan-bench/embed.py queries ...   # and score, as above
# the era audit: the SHIPPING OCR on each printing's art, classed per set
node --import tsx scripts/scan-bench/energy-eras.ts <art-high> --out scripts/scan-bench/energy-eras.data.json
SCAN_BENCH_DIR=$S node --import tsx scripts/scan-bench/bench.ts --datasets energy-synth --label <name> --out <dir>
node --import tsx scripts/scan-bench/by-era.ts <dir>/<name>.json [<dir>/<other>.json ...]
```

Classes (bench stratification only, nothing at runtime reads them):
- **A**: set code plus a bare number (`MEE EN 004`, SVE).
- **B**: a number pair.
- **C**: no collector number printed (Sun & Moon basics, My First Battle).
- **X**: the deployed art is a placeholder (48 trainer-kit printings), so the
  row is not a fair test.

The OCR misses small strips on the catalogue art, so `byEye` in the JSON holds
the spot-check corrections. A re-run keeps them, and `by-era.ts` applies them.
After the check: A 40, B 229, C 13, X 48. Five XY trainer-kit decks reuse ONE
image, which prints one number, across up to 12 cards of a type.

The summary's `NAMED-OPEN` line counts rows that landed named at family level
(`open`, "Lightning Energy · which printing?"):
- whether the truth was offered, and in the first 3;
- `WRONG-TYPE`: open rows whose family is not the truth's.

`by-era.ts` also counts a confident answer of another energy type as WRONG-TYPE.

## The acceptance test: the owner's own session (`field-session.mjs`)

Offline numbers are evidence, not the verdict. Every earlier round reported a
benchmark gain that the owner's phone did not show, because the bench replays
crops that were already captured, from sets that were already indexed. The
work is done when the owner's real session says so:

```bash
node scripts/scan-bench/field-session.mjs --since <session start, ISO>   # pull + list
# label <out>/labels.json: "truth" = the card id read off each crop, or "skip"
node scripts/scan-bench/field-session.mjs --score <out>                  # the verdict
```

It reads the deployed scanner's own telemetry (`/api/dev/scan-flags`, as QA),
one row per capture: the crop, the lock's sharpness, what was read, which rung
answered, whether it was confident. Scored per capture: CC (confident and
correct, the 95% target), CW (confident and wrong, at most 1%), PICK
(needs-you, truth in the list), MISS.

Baseline, 2026-11-25 (17 captures of Delta Reign, before the index top-up
and the focus gate): CC 6 (35.3%), CW 1, PICK 1, MISS 9.

Before each owner session, write down the predicted CC rate. If the session
misses it by more than 10 points, the benchmark is wrong about something, and
finding out what is the next task.

## How far away can a card be? (`size-sweep.py` + `size-sweep.ts`)

The size gate's floor (`apps/web/src/scan/ui/sizeGate.ts`) is set against this:
the sweep's best case, raised to 0.60 for what a real camera loses at distance.
Each card photo in the labeler queue that holds the card at more pixels than
the largest distance simulated is captured as the scanner would capture it at
nine distances. Each crop uses the 960 px square, the 5% margin, 480x670 and
JPEG 0.85, and is then read by the device OCR:

```bash
py scripts/scan-bench/size-sweep.py                                    # crops -> ~/deckpal-data/size-sweep
node --import tsx scripts/scan-bench/size-sweep.ts --shard 0/6         # one per core, i = 0..5
node --import tsx scripts/scan-bench/size-sweep.ts --report
```

There is no ground-truth id, and none is needed. Each card's own close read
(at 0.70 or 0.80 of the frame) is the reference, counted only where the catalog
vouches for it. The report gives, per distance:
- **kept:** the share of those fields still read;
- **misread:** how many read as a different valid card, the hazardous kind.

The sweep downscales sharp stills, so a real camera at distance (noise, focus
hunting) does a little worse than these curves.

## Caveats, read before trusting a number

- **Most crops are 229×320**, the size scan telemetry keeps, not the 480×670
  the device reads. OCR cannot read them, so OCR-dependent numbers are reported
  separately for the full-resolution rows (`FULL-RES crops`).
- **Without `--query-onnx` the vectors are fp32 on both sides**; production
  embeds the query with the int8 model. Rankings agree closely; absolute
  similarities differ by a few thousandths. Pass `--query-onnx <int8.onnx>` for
  the production pairing. Queries are embedded one at a time either way
  (`embed.py` `QUERY_BS`), because dynamic int8 picks its activation scale per
  batch, and a batched query is not the vector production computes.
- **Rung 9 (body text) never runs**: the local catalogue port has no
  `card_text` tokens. It only matters when OCR read neither a name nor a number.
- **Labels can be wrong.** Two were (2026-10-09, quad-check-a); rows carrying
  `relabelled: true` say why. When the scanner disagrees with a label with
  confidence, look at the crop before believing the label.

## The auto-capture re-arm on the owner's sessions (retired 2026-11-27)

`owner-rearm.ts` measured the look re-arm (`scan/ui/rearm.ts`) on the owner's
three recorded phone sessions: what it did with the locks the captured-region
policy refused. Both modules were retired on 2026-11-27 for the presentation
episode (`scan/ui/presentation.ts`; decision "a flip is always captured"), and
the script with them. Its by-eye labels stay, in `owner-rearm-labels.json`:
every refused lock of those sessions marked `new <card>`, `same <card>` or
`motion`, which is still ground truth for any later policy. The lock-stream
replays of the same sessions now live in
`apps/web/src/scan/engine/__tests__/owner-session*-regressions.test.ts`
(`presentationReplay.ts`). The script is in git history before that date.
