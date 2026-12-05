# scripts/scan-bench/video — a video file as the scanner's camera

One question: **pointed at a continuous stream, what does the shipping scanner
auto-capture?** Which frame fires, which locks are swallowed as duplicates,
which cards never fire at all, and whether the crop that does fire is one the
identification bench can read.

The replay runs the engine's per-frame path and Scan.tsx's auto-capture
policy over a video, offline, and writes the 480x670 crops the device would
have POSTed. It does **no identification**. Feed `captures/` to
`scripts/scan-bench/bench.ts` for that.

## Scoring a replay against ground truth

`score_video.py` identifies every fired capture with the identity matcher
(production pairing, the model's gate including the wide tier) and matches it
by time to hand-made ground truth in `~/deckpal-data/video-bench/gt/<id>.json`
(appearances with `start`/`end`, `cardId` or `candidates`, `capturable`):

```bash
python scripts/scan-bench/video/score_video.py --run runs/<name> [--show-wrong]
```

It prints capture recall, auto-ID recall (confident and right), duplicate
captures inside one appearance, stray captures outside every appearance, and
confident-wrong captures (the number that must stay 0).

Only captures inside the ground truth's `window` are scored. A replay usually
runs the whole video, and nobody has looked at what a capture outside the
labelled stretch shows. A capture taken while two cards are on screen at once,
so that both appearances' own windows hold it, is right if it names either card.

## Missed flips (`missed_flips.py`, `missed_resim.ts`)

The replay runs the same missed-flip watch Scan.tsx runs
(`apps/web/src/scan/ui/missedFlip.ts`, observe-only: captures are unchanged).
Each `frames.jsonl` row where it fired carries `miss` (the `episode-miss`
record: `lockTicks`, `gates`, `departTicks`, `runMs`, `msSincePrevCapture`)
and `notice: 1` where the screen would say "Missed one — hold it a moment".

```bash
python scripts/scan-bench/video/missed_flips.py --run runs/<name> [--set seven|flip] [--show]
# other thresholds, without replaying the video:
node --import tsx scripts/scan-bench/video/missed_resim.ts --run runs/<name> --label <l> --tuning '{"noticeMinLockTicks":3}'
python scripts/scan-bench/video/missed_flips.py --run runs/<name> --misses <l>
```

Against the ground truth it counts records and notices that fall on an
appearance that was never captured (true) or not (false; a false notice is
split into one inside a taken card's appearance and one over no card), the
false notices per 60 s of appearance time, and how many uncaptured appearances
that locked got a record, with the reason for the rest (all lock ticks
WATCHING, fewer than 3 uncovered ticks, or judged the last card leaving).

## The strip re-read on real consecutive frames (`--rereads`, `strip_vote.ts`)

`replay.ts --rereads N` also writes, after each fire, up to N more crops of the
same card: every later tick, within 4 s, on which the presentation episode is
still WATCHING and the engine still locks the fired track (`rereads/<fire>/`,
`rereads.jsonl` with each frame's time since the shutter and the engine's focus
measure). `strip_vote.ts` reads the capture as the device does, reads each
frame strip-only as the device re-reads it, runs the device's frame plan
(`scan/ui/stripReread.ts` `pickRereadFrames`) and vote (`ocr/stripVote.ts`), and
scores the number pair and set code against the ground truth, before and after:

```bash
node --import tsx scripts/scan-bench/video/replay.ts <ids> --rereads 16 --out ~/deckpal-data/video-bench/strip-vote
node --import tsx scripts/scan-bench/video/strip_vote.ts --run strip-vote [--plans K:gapMs:windowMs[:minSharpness],...] [--show]
```

Pack-opening footage is 480-810 px across the engine square, and many videos
burn a caption over the bottom of the card, so the strip is rarely legible: the
run says more about whether later frames exist (and whether the vote stays
silent on junk) than about how often it finds a key.

## Running

```bash
# Inputs: ~/deckpal-data/cc-videos/raw/<id>.mp4. A path to any video also works.
node --import tsx scripts/scan-bench/video/replay.ts JP-MdK4Kr00 RLULfTjTFSs 46OLXH5-aLQ
node --import tsx scripts/scan-bench/video/replay.ts clip.mp4 --start 10 --end 40
```

| flag | default | meaning |
|---|---|---|
| `--fps` | 8 | detect cadence (field telemetry `perf.hz` ≈ 8.1) |
| `--busy-ms` | 500 | how long a capture holds `captureBusyRef` (see Deviations) |
| `--lock-ticks` | shipping `DEFAULT_LOCK_TICKS` | the lock dwell, to replay another value |
| `--tuning '{...}'` | the shipping values | the presentation machine's thresholds (`scan/ui/presentation.ts` `PresentationTuning`), e.g. `'{"settleTicks":1}'` |
| `--no-size-gate` | off | replay the policy without the size gate (`scan/ui/sizeGate.ts`), the policy before 2026-11-26 |
| `--batch` | 16 | LC050 frames per sidecar call |
| `--timeline-every` | fps | ticks between timeline tiles (1 per second by default) |
| `--out` | `~/deckpal-data/video-bench` | output root |
| `--aim x,y,side` | off | point the phone: the engine square's SOURCE rect, fixed for the whole run (see "Aiming the phone") |
| `--second-look` | off | `EngineOptions.secondLook` (`engine/second-look.ts`): re-infer on a crop around the quad when has_obj is below acquire |
| `--second-look-scale` / `-gate` / `-agree` / `-quad` | the engine's: 1.3 / `reticle` / 0.5 / `first` | the second look's crop scale, when it runs (`reticle`, or `any` tick below acquire), the IoU the two looks must agree at (0 = off), and whose quad is kept (`first`, or `second` for the crop's) |

Environment: `PY` (default `~/deckpal-data/venvs/scanid/Scripts/python.exe`,
which needs numpy + onnxruntime), `FFMPEG` (default: the path in
`~/deckpal-data/cc-videos/ffmpeg-path.txt`, then `ffmpeg` on PATH),
`DECKPAL_DATA`, `LC050_THREADS` to pin ORT's threads, and `LC050_MODEL` to replay
another checkpoint than the shipped `lc050.onnx` (a refit presence head, held out
per video: `presence_head.py export --exclude <id>`). The sidecar always
runs with `OPENBLAS_NUM_THREADS=1`. A 60-80 s short takes 10-15 s of wall time.

## Outputs, per video, under `<out>/<videoId>/`

| file | what |
|---|---|
| `captures/<t>.jpg` | every FIRED capture: 480x670, 5% margin, JPEG q85. `<t>` is video seconds |
| `suppressed/<t>-<reason>-trk<id>.jpg` | the first suppressed lock of each track for each reason, warped the same way, so you can judge by eye whether the suppression refused a duplicate or a new card |
| `captures.jsonl` | one row per fired capture (`suppressed: false`) and per suppressed lock episode (`"watching"` / `"busy"` / `"cardback"` / `"far"`): `t`, frame index `i`, `trackId`, `trackAge`, `quad` (canonical 416), `quadStream` (960x1280 stream), `quadSource` (video px), `hasObj`, `gateOpen`, `saturation`, `aspect`, `parallel` (the straddle ratio), `motionPx`, `sharpness`, `state` (the presentation machine's), `fireKind` on a fire (`first` / `disturbed` / `drift`), and for suppressed rows `trackFiredAt` |
| `frames.jsonl` | one row per detect tick: `hasObj`, `gate`, `obs` (the gated, refined quad) with `obsWhy` when the tracker's reticle filter would refuse it, `sat`, `stable` tracks (`id`, `age`, coasting `c`, `q`, `mot`, and `why` when the track is not lock-eligible), `pending`, `locked`, `look` and `spot` (the lock's and the watched spot's looks, base64), `st` (idle / watching / broken), and `event` (`fire` / `watching` / `settling` / `busy` / `cardback` / `far` / `capture-failed`) |
| `contact.png` | the fired captures, timestamped, with sharpness/motion/saturation under each |
| `contact-suppressed.png` | the suppressed crops |
| `timeline.png` | the canonical frame once a second, with the reticle (grey), the observation (yellow), stable tracks (green; dark green while coasting) and the lock (red). A red border means a capture fired since the previous tile, orange means only suppressions happened |
| `summary.json` | the counts below, the tick funnel and blocker histograms, and the geometry |

Counts in `summary.json` and on the console:

- **lockTicks**: ticks where the engine reported a lock.
- **lockedTracks**: distinct track ids that reached a lock.
- **captures**: fired captures.
- **watchingHeldTracks**: locked tracks that never fired because the
  presentation episode was WATCHING (`scan/ui/presentation.ts`): the card it
  captured was still in view, or a new card arrived without the episode seeing
  a break. The first is the policy working; the second is its miss, and
  `frames.jsonl`'s `st` and looks say which.
- **firstFires / disturbedFires / driftFires**: captures by why the episode
  fired. A `drift` is a silent probe on the device, dropped if identity names
  it the same card at a close look; this replay has no identity and counts it.
- **busyDeferredTracks**: locks that arrived inside the busy window. At 8 Hz a
  new track can't lock before age 5 (625 ms), so this is almost always 0.
- **cardBackTracks**: locked tracks that never fired because the card-back gate
  (`engine/cardBack.ts`) judged them a card back.
- **funnel**: gate open > observed > in reticle > stable > lock-eligible >
  locked, in ticks, with the reasons each step lost ticks to (`blockers`).

`sharpness` is the variance of the 3x3 Laplacian over the card interior (10%
inset) of the lossless crop. Below ~50 is visibly smeared, and sharp card print
scores several hundred. Compare it within one video: source resolution moves it
a lot. `motionPx` is the mean corner movement of the locked track's raw
observation since its previous observation, in canonical 416 px. It includes
the detector's own corner noise, which is roughly 2-10 px on a still card.

## What is the product and what is not

Every decision is made by an imported shipping module, never by a copy of its
rules:

| stage | shipping code |
|---|---|
| presence gate | `engine/gate.ts` `createPresenceGate` (0.80 / 0.30) |
| refinement, card signature | `engine/refine.ts` `gradientField`, `refineQuadChecked`, `quadMeanSaturation` |
| tracker | `engine/tracker.ts` `createTracker` |
| lock (dwell, aspect, straddle, saturation) | `engine/index.ts` `createLockPolicy` |
| reticle, canonical square | `engine/frame.ts` `reticleForAspect`, `squareCrop`, `modelPointsToCanonicalQuad`, `canonicalQuadToCrop` |
| when a card is taken again | `scan/ui/presentation.ts` `createPresentation` (the episode) |
| a card's look, the spot look | `engine/look.ts` `cardLook` (the lock's, and the watched quad's: `EngineState.spotLook`) |
| the fire decision, the card-back gate and holds | `scan/ui/autoCapture.ts` `decideAutoCapture`, `createCardBackHolds`; `engine/cardBack.ts` `isCardBackLook`, `cardBackDistance` |
| rectification | `engine/rectify.ts` `expandQuad(CAPTURE_MARGIN)` + `rectifyImageData` at `cardRectSize()` |
| model tensor | `engine/preprocess.ts` `rgbaToBGRPlanar` |

The glue is mirrored, because it lives inside a canvas closure and a React
effect that node can't run. `session.ts` cites the lines for each piece:
index.ts `tick()` (619-736), `capture()` (799-840), and Scan.tsx's auto-capture
effect (1237-1306) and `runCapture` (1197-1232).

### The virtual phone (`phone.ts`)

The engine only reads the **centre square of the camera stream**. So the video
is first made to look like the stream the owner's phone delivers. Every
telemetry record with a `stream` field says 960x1280, which comes from
camera.ts:41's 1280x960 request rotated to portrait. Each frame goes through:

1. the largest centred 3:4 portrait crop of the video frame;
2. a lanczos resize of that crop to 960x1280;
3. `squareCrop(960, 1280)`, the engine's own function, which gives the centre
   960x960. That square is the capture buffer, as `grabCaptureFrame` holds it.

From the square, the model input (256) and the refiner's working image (416)
are smooth downscales, as `drawModelInput` and `grabWork` make them.

## Deviations, each one precise

1. **Pixels.** ffmpeg decodes and does the viewport crop and resize. sharp
   (lanczos3) stands in for canvas `drawImage` for the 256 and 416 downscales,
   the same substitution `__tests__/offline-harness.ts` makes. The browser's
   resampler differs, so there are sub-pixel differences in model input.
2. **Model.** LC050 (`apps/web/public/scan-assets/lc050.onnx`) runs under
   python onnxruntime in a long-lived process (`lc050_stream.py`), one frame per
   `run()` call as `ort_sidecar.py` does, instead of under onnxruntime-web WASM.
   It's the same graph. ORT-web's loader is the only thing not covered.
3. **JPEG.** sharp's libjpeg at quality 85 replaces the browser's
   `convertToBlob({ quality: 0.85 })`. `check-a.ts` makes the same substitution.
4. **Clock.** Detect ticks happen at exactly `i / fps` of video time. The
   device's ticks are a 120 ms floor plus "previous tick finished" on rAF
   (index.ts:738-757), which measures 7.5-8.1 Hz with jitter. The presentation
   machine's `performance.now()` is replaced by tick time, so its 400 ms
   photosensitivity gap is quantised to 125 ms.
5. **Capture frame.** The capture warps the tick's own frame with the tracked
   track's `raw ?? quad`. That is what `capture()` does via its double-buffered
   `capRead`. On the device the effect runs a few ms after the emit, and no
   other tick can land in that window, so the frame is the same one.
6. **Busy window.** `captureBusyRef` is browser timing. It covers `capture()`
   plus `handleCaptured` up to `markArrived()`: one frame, the 300 ms courier
   and the 90 ms bump (motion.ts), about 500 ms in all. Identify, OCR and the
   embed are detached (Scan.tsx:991-1006) and don't count. `--busy-ms` changes
   the window.
7. **Fire timing.** `presentation.fire` runs at the tick on the device too (the
   capture's episode opens when `capture()` is called), so nothing differs.
8. **Not modelled.** The `step === 'scan'` / `binExpanded` gates (assumed
   scanning throughout), manual Capture, Discard-and-retake (which lets the episode go), the lock
   recorder's 2 s throttle (not a decision), and the identity race (detached
   from capture) — so neither the same-card flag nor the drift discard
   (`scan/ui/repeat.ts`) is replayed: every fire counts as a capture.
9. **Nobody aims the phone.** The virtual phone is fixed to the video's centre.
   A card the creator holds off-centre, or so close that it overfills the
   square, is a card a real user would have re-aimed or backed away from
   (`--aim` points it somewhere else for a whole run; see below). Most
   shorts are 608x1080, so the 960 square carries only 608 px of real detail.
   Captures are softer than a phone's, and blur comes from the source's own
   30 fps exposure. The same goes for distance: a card the size gate holds
   (`scan/ui/sizeGate.ts`, too small to read) is one a real user is told to
   come closer to, and footage cannot. `summary.json`'s `farTracks` counts the
   locked tracks that never fired for it: the gate's cost on a video, which a
   phone would mostly not pay.

## Aiming the phone (`--aim`)

Deviation 9 has a knob. `--aim x,y,side` places the engine square at a chosen
square of the SOURCE frame (clamped inside it) instead of the centre, as a user
pointing the phone at that spot would, and keeps it there for the whole run:
nobody re-aims per card, and a per-card aim would be ground truth leaking into
the replay. It applies to every video on the command line, so aim one video per
run. The engine reads only the square, so nothing else changes.

WuheDPVq_Bo needs it. The creator holds every card low and right in a 1920x1080
frame: the centred square spans source y 135-945, and the card's bottom edge
sits below 945 in 18 of the 23 appearances where it could be measured, with its
right edge ~10 px inside the square's. LC050 reads a card with an edge out of
view as nothing, so 45 of 49 capturable appearances never cleared the gate.
`--aim 770,270,810` (same scale, moved onto the card column, bottom-aligned)
is what a user would see, and takes auto-ID from 3 to 13 of 49 with no other
change. Score it with the same GT; the times do not move.

JP-MdK4Kr00 cannot be fixed this way: its cards overfill the 608 px square and
their right edge is outside the SOURCE frame (edge-clipped in the GT notes), so
there is nothing to aim at. A user would back away; the footage cannot.

## Reading a run

- **No locks at all for stretches**: check the `timeline.png` hasObj values. A
  card that fills the whole square, or has an edge outside it, has no complete
  outer boundary in view, and LC050's presence head reads it as nothing
  (hasObj ≈ 0). If the card IS fully in view and hasObj is still low, look at
  what surrounds it: the presence head is a global average over the whole
  input, so a busy far background out-votes the card (`engine/second-look.ts`).
  For that reason, the shipped model has a second presence head fitted on
  these videos and on the owner's phone frames, and takes the max of the two
  (`presence_head.py`, 2026-10-11). So the shipped model has SEEN the 20 videos
  it was fitted on. To measure one of those fairly, replay it with
  `LC050_MODEL` set to a model whose refit never saw it
  (`export --exclude <id>`). A video added later is unseen until the next
  refit.
- **A new card that never fired**: look in `frames.jsonl` around it. `st: watching`
  on its locks means the episode never saw a break: compare `look` with the
  episode's first looks (a swap of two cards of one set and type can read as
  quiet), and check whether the tracker kept the id across it.
- **A blurred capture**: compare `motionPx` at the fire with the same track's
  later `mot` in `frames.jsonl`. The capture fires on the first lock tick (track
  age 5, 0.625 s after acquisition). The episode then holds for as long as
  the track lives, so a sharper frame a second later never replaces it.
