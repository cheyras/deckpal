"""The missed-flip watch on replayed videos: are its records true, and is its notice quiet?

    python scripts/scan-bench/video/missed_flips.py --run runs/<name> [videoId ...]

Reads a replay's frames.jsonl (the `miss` and `notice` fields that
scan/ui/missedFlip.ts writes through session.ts) and captures.jsonl, against
the hand-made ground truth in ~/deckpal-data/video-bench/gt/<id>.json. Pure
bookkeeping over the replay's own outputs; no identification, no network.

For each `episode-miss` record, the run it describes is rebuilt from the tick
it was declared on (`runMs`, plus the MISS_LEAVE_TICKS that declared it). A
record is TRUE when that run overlaps a ground-truth appearance that no fired
capture landed in (LEAD_S/LAG_S as score_video.py), and FALSE otherwise: the
card was taken after all, or there was no card.

Printed per video and in total:
  - records, true / false;
  - notices (what the pill would have said), true / false, and false notices
    per 60 s of appearance time (stretches where one card is in view): the
    WI-10 hard gate is <= 1 per 60 s;
  - coverage: of the capturable swaps (appearances after the first) that the
    replay ever LOCKED and never captured, the share a record overlaps (the
    WI-10 report target is >= 80 %).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

VB = Path.home() / "deckpal-data" / "video-bench"
SEVEN = ["46OLXH5-aLQ", "BO1Wa-evt6k", "Ep7NokxQ0q4", "JP-MdK4Kr00", "QOWR1q_Vaek", "RLULfTjTFSs", "WuheDPVq_Bo"]
FLIP = ["46OLXH5-aLQ", "8nqqNrDo3CE", "ARAWSwYFz2I", "Gc9d5_87odU", "QOWR1q_Vaek"]
LEAD_S = 0.25
LAG_S = 0.6
TICK_S = 0.125
LEAVE_TICKS = 3  # missedFlip.ts MISS_LEAVE_TICKS


def jl(p: Path):
    return [json.loads(l) for l in p.read_text(encoding="utf8").splitlines() if l.strip()] if p.exists() else []


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("videos", nargs="*")
    ap.add_argument("--run", required=True)
    ap.add_argument("--set", choices=["seven", "flip", "all"], default="all")
    ap.add_argument("--show", action="store_true", help="list every record with its verdict")
    ap.add_argument("--misses", default="", help="score misses-<label>.jsonl (missed_resim.ts) instead of the replay's own frames")
    a = ap.parse_args()
    vids = a.videos or (SEVEN if a.set == "seven" else FLIP if a.set == "flip" else sorted(set(SEVEN) | set(FLIP)))
    T = dict(rec=0, rec_true=0, notice=0, notice_true=0, app_s=0.0, uncaptured=0, covered=0)
    # Why an uncaptured swap has no record: every lock tick inside it was
    # WATCHING (the machine never saw the swap), or it was uncovered for fewer
    # than MISS_LOCK_TICKS ticks, or it was judged the last card leaving.
    why_missed = dict(watching=0, short=0, departing=0)
    for vid in vids:
        gt = json.loads((VB / "gt" / f"{vid}.json").read_text(encoding="utf8"))
        root = VB / a.run / vid
        frames = jl(root / "frames.jsonl")
        fired = [c["t"] for c in jl(root / "captures.jsonl") if not c.get("suppressed")]
        lo, hi = gt.get("window", [0, 1e9])
        apps = [x for x in gt["appearances"] if x["start"] >= lo and x["end"] <= hi]
        cap_apps = [x for x in apps if x.get("capturable")]

        def taken(x) -> bool:
            return any(x["start"] - LEAD_S <= t <= x["end"] + LAG_S for t in fired)

        mrows = jl(root / f"misses-{a.misses}.jsonl") if a.misses else [f for f in frames if "miss" in f or f.get("notice")]
        recs = []
        for f in mrows:
            if "miss" not in f or not (lo <= f["t"] <= hi):
                continue
            m = f["miss"]
            end = f["t"] - LEAVE_TICKS * TICK_S
            start = end - m["runMs"] / 1000
            hit = [x for x in apps if x["start"] - LEAD_S <= end and start <= x["end"] + LAG_S]
            true = any(not taken(x) for x in hit)
            # A false record is either inside a card's stretch that WAS taken
            # (the hard gate's "one card stays in view"), or over no labelled card.
            recs.append(dict(t=f["t"], start=start, end=end, notice=bool(f.get("notice")), true=true, stretch=bool(hit), m=m))
        # A notice can come later than its record (the pending branch: a new
        # lock within 1.5 s); it belongs to the latest record before it.
        notices = [f["t"] for f in mrows if f.get("notice") and lo <= f["t"] <= hi]
        n_true = n_stretch = 0
        for t in notices:
            owner = [r for r in recs if r["t"] <= t]
            n_true += bool(owner and owner[-1]["true"])
            n_stretch += bool(owner and not owner[-1]["true"] and owner[-1]["stretch"])
        app_s = sum(x["end"] - x["start"] for x in apps)
        unc = cov = 0
        for x in cap_apps[1:]:
            locked = any(f.get("locked") is not None and x["start"] <= f["t"] <= x["end"] for f in frames)
            if not locked or taken(x):
                continue
            unc += 1
            c = any(r["start"] <= x["end"] + LAG_S and x["start"] - LEAD_S <= r["end"] for r in recs)
            cov += c
            if not c:
                ticks = [f for f in frames if f.get("locked") is not None and x["start"] <= f["t"] <= x["end"]]
                uncovered = [f for f in ticks if f.get("st") != "watching" and f.get("event") != "cardback"]
                if not uncovered:
                    why_missed["watching"] += 1
                elif len(uncovered) < 3:
                    why_missed["short"] += 1
                else:
                    why_missed["departing"] += 1
        rt = sum(r["true"] for r in recs)
        fn = len(notices) - n_true
        print(
            f"{vid:13s} records {len(recs):3d} (true {rt:3d}, false {len(recs) - rt:3d}) | notices {len(notices):3d} "
            f"(true {n_true:3d}, false {fn:3d} = {n_stretch} in a taken card's stretch + {fn - n_stretch} over no card; "
            f"{60 * n_stretch / app_s if app_s else 0:.2f} per 60 s of stretch, {app_s:.0f} s) | "
            f"uncaptured locked swaps {unc:3d}, recorded {cov:3d}"
        )
        if a.show:
            for r in recs:
                print(f"    {r['t']:7.2f}s  run {r['start']:.2f}-{r['end']:.2f}  {'TRUE ' if r['true'] else 'false'}  {'NOTICE ' if r['notice'] else ''}{r['m']}")
        T["rec"] += len(recs)
        T["rec_true"] += rt
        T["notice"] += len(notices)
        T["notice_true"] += n_true
        T["notice_stretch"] = T.get("notice_stretch", 0) + n_stretch
        T["app_s"] += app_s
        T["uncaptured"] += unc
        T["covered"] += cov
    fn = T["notice"] - T["notice_true"]
    print(
        f"{'ALL':13s} records {T['rec']:3d} (true {T['rec_true']:3d}, false {T['rec'] - T['rec_true']:3d}) | notices {T['notice']:3d} "
        f"(true {T['notice_true']:3d}, false {fn:3d} = {T.get('notice_stretch', 0)} in a taken card's stretch + {fn - T.get('notice_stretch', 0)} over no card; "
        f"{60 * T.get('notice_stretch', 0) / T['app_s'] if T['app_s'] else 0:.2f} per 60 s of stretch, {T['app_s']:.0f} s) | "
        f"uncaptured locked swaps {T['uncaptured']:3d}, recorded {T['covered']:3d} "
        f"({100 * T['covered'] / T['uncaptured'] if T['uncaptured'] else 0:.0f}%)"
    )
    print(f"unrecorded uncaptured swaps: all lock ticks WATCHING {why_missed['watching']}, uncovered < 3 ticks {why_missed['short']}, judged the last card leaving {why_missed['departing']}")


if __name__ == "__main__":
    main()
