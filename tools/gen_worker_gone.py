#!/usr/bin/env python3
"""Generate the explicit-410 slug list the redirect worker embeds.

Why this exists, and why it is NOT part of gen_worker_fallbacks.py
------------------------------------------------------------------
The two lists answer opposite questions and take input from different places:

    INTERNAL_FALLBACKS   "this slug is hidden but alive upstream, send it there"
                         input: games.json (the catalogue)
    410 list             "this slug is dead everywhere, stop redirecting to a
                         404 that will never resolve"
                         input: measured request paths — these slugs are NOT in
                         games.json at all, which is exactly why play 404s

Merging them into one generator would force a single input source onto two
different questions. Kept separate on purpose.

The defect being fixed
----------------------
The worker's fallthrough answers every unknown `/games/<slug>` with
`301 -> play.poki2.online/game/<c>/<slug>/`. For a slug play does not serve,
that destination is a 404: a redirect whose Location is a dead page. Google
follows it, gets 404, and treats the redirect as pointing at nothing.

Measured 2026-12-04, per slug, against every host that could serve it:

    vex5            mobileapp 404 · m 404 · azgames 404 · play 404   dead
    ns-shaft        mobileapp 404 · m 404 · azgames 404 · play 404   dead
    impossiblequiz  mobileapp 404 · m 404 · azgames 404 · play 404   dead
    DogeMiner       mobileapp 404 · m 404 · azgames 404 · play 404   dead
    motox3m         ALIVE at m.poki2.online/game build, but that host
    motox3m-pool      roots 404, serves `Disallow: /`, and publishes no
    motox3m-winter    canonical — it is an asset origin, not a site. Sending a
    motox3m-spooky    public legacy URL there would hand visitors and crawlers
                      to a host that asks not to be crawled.

`vex3/4/6` answer 200 while `vex5` does not, i.e. this is not a rename — the
version simply is not in the catalogue. Mapping vex5 to vex4 would be a content
decision, not a redirect fix, and is deliberately not taken here.

Why 410 and not 404
-------------------
Both are equally non-indexable, so this is not an SEO trick. 410 states a fact:
these legacy shapes are retired and will not return. 404 keeps inviting a
recrawl of a path that has nothing behind it. The worker already uses 410 for
other retired shapes (`/games/page/7/`, `/games/*.css`), so this keeps one
answer for one situation instead of two.

The assertion that keeps this honest, and what it cannot do
------------------------------------------------------------
Before emitting a slug, this script re-probes its play destination. A slug that
now answers 200 is DROPPED from the list and reported, because a game that came
back must not stay permanently 410 — the same discipline as the fallback
generator's 200-check, pointed the other way.

What the probe cannot do is DISCOVER slugs, and the file should not pretend
otherwise: an invented slug also answers 404, so "404 at play" alone would
admit anything. The candidate list below is not inferred, it comes from measured
legacy request paths (07-measure/data/deadend-slugs.txt: paths the zone actually
received over 30 days, each one individually verified to land on a play 404).
The probe's job is narrower and that is the whole point — it can only REMOVE.

Usage
-----
    python3 tools/gen_worker_gone.py            # probe + print
    python3 tools/gen_worker_gone.py --write    # patch index.js
    python3 tools/gen_worker_gone.py --check    # exit 1 if drifted
"""
from __future__ import annotations

import argparse
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORKER = ROOT / "workers" / "redirect-query-to-path" / "index.js"

BEGIN = "// BEGIN GENERATED GONE"
END = "// END GENERATED GONE"

# Measured dead-end slugs — one per legacy path above, deduplicated.
#
# NOT inferred by probing. These are paths the zone actually received over
# 30 days (07-measure/data/deadend-slugs.txt), each individually verified on
# 2026-12-04 to land on a play 404. The probe below can only remove entries;
# it cannot add them, because an invented slug would also 404.
#
# `jumppydog` and `herojump` are absent on purpose: they are alive upstream and
# handled by INTERNAL_FALLBACKS. Their `mobileapp_mobile/` forms are the same
# slug arriving by the legacy mobile shape, so the slug check covers both.
CANDIDATES = [
    "DogeMiner",
    "impossiblequiz",
    "motox3m",
    "motox3m-pool",
    "motox3m-spooky",
    "motox3m-winter",
    "ns-shaft",
    "vex5",
]

PLAY = "https://play.poki2.online"


def http_code(url: str) -> str:
    p = subprocess.run(
        ["curl", "-s", "-o", "/dev/null", "-m", "20", "-w", "%{http_code}", url],
        capture_output=True, text=True)
    return p.stdout.strip() or "000"


def build() -> tuple[list[str], list[str]]:
    gone: list[str] = []
    problems: list[str] = []
    for slug in CANDIDATES:
        dest = f"{PLAY}/game/{slug[0].lower()}/{slug}/"
        code = http_code(dest)
        if code == "200":
            # The game came back. A live destination must not be 410'd.
            problems.append(f"{slug}: play now answers 200 — dropped from 410 list")
            continue
        if code != "404":
            # Anything other than a clean 404 (000 timeout, 5xx, 301) is not
            # evidence of death; refuse to decide on it.
            problems.append(f"{slug}: play answered {code}, not 404 — unproven, skipped")
            continue
        gone.append(slug)
    return gone, problems


def render(gone: list[str]) -> str:
    lines = [BEGIN,
             "// Generated by tools/gen_worker_gone.py. Do not edit by hand.",
             "//",
             "// Slugs that are dead on every host that could serve them, measured",
             "// 2026-12-04 (mobileapp / m / azgames / play, all 404). Answering them",
             "// with a 301 to play/poki2.online/game/<c>/<slug>/ produces a redirect",
             "// whose destination is a 404, so the worker states the truth instead.",
             "//",
             "// The motox3m variants are here despite a 200 at m.poki2.online: that",
             "// host roots to 404, serves `Disallow: /`, and declares no canonical.",
             "// It is an asset origin, not a site, so it is not a destination.",
             "//",
             "// Entries are LOWERCASE because the worker folds the incoming slug",
             "// with toLowerCase() before testing. It has to: the worker otherwise",
             "// preserves the caller's case (/games/DOGEMINER/ -> /game/d/DOGEMINER/),",
             "// so a case-sensitive set would let /games/dogeminer/ through while",
             "// catching /games/DogeMiner/. Emitting the source spelling here would",
             "// silently disable the whole list — the one slug that is not already",
             "// lowercase is precisely the one that would break it.",
             "const KNOWN_GONE = new Set(["]
    for slug in sorted(gone):
        lines.append(f'  "{slug.lower()}",')
    lines += ["]);", END]
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()

    gone, problems = build()
    print(f"{len(gone)} slug(s) to 410:")
    for s in sorted(gone):
        print(f"  {s}")
    if problems:
        print("\nnot included:")
        for p in problems:
            print(f"  {p}")

    block = render(gone)
    src = WORKER.read_text()
    pat = re.compile(re.escape(BEGIN) + r".*?" + re.escape(END), re.S)
    if pat.search(src):
        new = pat.sub(lambda _: block, src)
    else:
        anchor = "function redirect(location)"
        if anchor not in src:
            print("cannot find insertion anchor", file=sys.stderr)
            return 1
        new = src.replace(anchor, block + "\n\n" + anchor, 1)

    if a.check:
        same = new == src
        print("\nCLEAN" if same else "DRIFT")
        return 0 if same else 1
    if a.write:
        WORKER.write_text(new)
        print(f"\nwrote {WORKER}")
        return 0
    print("\n(dry-run — pass --write to patch index.js)")
    return 0


if __name__ == "__main__":
    sys.exit(main())