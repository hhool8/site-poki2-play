/**
 * Legacy /games/* → play.poki2.online canonical pages.
 *
 * Route: poki2.online/games/*   (see wrangler.worker.toml)
 *
 * ---------------------------------------------------------------------------
 * Why this worker must not fall through to fetch()
 * ---------------------------------------------------------------------------
 * Measured 2026-12-04 over 30 days of Cloudflare zone analytics. The first
 * version of this comment claimed that deleting `fetch()` would remove 6,520
 * gateway timeouts. **That claim was wrong and is retracted here**, because a
 * comment that misdiagnoses the cause sends the next reader looking in the
 * wrong place. The corrected measurements:
 *
 *   poki2.online host only, /games*, 30 days, 384 distinct paths:
 *     requests 13,975   301 7,114   504 6,755   429 60
 *                       404 18      405 14      410 13
 *     by user agent: crawler 7,073  nginx 6,756  other 134  browser 12
 *
 * The 504s are NOT produced by this worker. Evidence:
 *
 *   - After deploying the no-fetch version on 2026-12-03 19:14 UTC, 79 further
 *     504s arrived within hours, all from `nginx-ssl early hints`, and 18 of
 *     them (23%) hit `/`, `/game/b/breakingthebank/`, `/blog/...`, `/fgame/...`
 *     — paths this worker's route (`poki2.online/games/*`) never sees. A
 *     timeout this worker caused cannot occur outside its own route.
 *   - Over 30 days the same UA produces ~1,000 504s per day, and 70-85% of them
 *     are outside `/games/*`. 2026-11-26..28: 3,127 total, 2,435 outside.
 *   - Replaying the exact UA against this worker answers normally:
 *       GET /games/vex4/       UA=nginx-ssl early hints -> 301 (0.58s)
 *       GET /games/geodash     UA=nginx-ssl early hints -> 301 (0.62s)
 *       GET /games/motox3m.css UA=nginx-ssl early hints -> 410 (0.59s)
 *
 * So the 504s are the retired mobile upstream's own behaviour, present before
 * and after this worker, and unaffected by it. `fetch()` is still removed for
 * the reasons that do hold: a legacy shape has no page on this host
 * (`dist/games/` does not exist; `/games/index.html` answers 404), so
 * forwarding the request only spends a subrequest to reach a guaranteed miss,
 * and an explicit answer is cacheable while a pass-through is not.
 *
 * A second measured defect of the same shape: the old code gated everything on
 * `request.method === "GET"`, so HEAD fell through to fetch and answered 404
 * while GET on the same path answered 301. A redirect that only works for one
 * verb is a redirect that half-works.
 *
 * Browsers are 12 of the 13,975 requests (0.09%), on three paths. So the
 * honest purpose of this worker is *keeping 7,114 crawler arrivals pointed at
 * the canonical page*, not driving traffic — and the 4.6% of 301s whose
 * destination 404s is a correctness bug to fix separately, not a reason to
 * remove the other 96%.
 *
 * ---------------------------------------------------------------------------
 * What it answers now
 * ---------------------------------------------------------------------------
 *   /games                -> 301 https://play.poki2.online/
 *   /games/               -> 301 https://play.poki2.online/
 *   /games/<slug>         -> 301 https://play.poki2.online/game/<c>/<slug>/
 *   /games/mobileapp_mobile/<slug>
 *                         -> 301 https://play.poki2.online/game/<c>/<slug>/
 *   <slug> in INTERNAL_FALLBACKS
 *                         -> 301 https://mobileapp.poki2.online/mobile/<slug>/
 *   <slug> in KNOWN_GONE
 *                         -> 410 Gone   (was 301 into a play 404)
 *   anything else         -> 410 Gone   (no fetch, no upstream call)
 *
 * /games and /games/ are answered HERE rather than left to `_redirects`
 * because this route may claim those paths first; letting them reach the
 * fallback would replace a working 301 with a 410.
 *
 * ---------------------------------------------------------------------------
 * Why two slugs go to the internal host instead of play
 * ---------------------------------------------------------------------------
 * `jumppydog` and `herojump` are `show:false` in games.json, so play builds no
 * page for them and `/game/j/jumppydog/` is a 404 — while the games themselves
 * are alive at `mobileapp.poki2.online/mobile/<slug>/` (200, real build with a
 * <canvas>). Both were `show:true` in 706 and 737 of the 1,324 historical
 * games.json snapshots before being switched off, so the hidden state is a
 * decision, not an oversight; this worker respects it by not routing them to a
 * play page that would have to be un-hidden first.
 *
 * mobileapp.poki2.online is the internal game-resource host (its README: "just
 * running version for relaxing. I did not own source code"). It is kept
 * non-indexable rather than blocked: all 169 of its game pages carry
 * `noindex,follow` plus a self-canonical, and its robots.txt allows crawling.
 * `Disallow: /` there would be self-defeating — a crawler that cannot fetch a
 * page cannot observe its `noindex`, so any URL it already holds would stay
 * indexed. The map is generated (tools/gen_worker_fallbacks.py) and asserts
 * that each upstream still answers 200, so a hidden game whose build has died
 * cannot silently become a redirect target.
 *
 * 410 rather than 404 for the leftovers: these are retired legacy shapes that
 * will never return, and 410 states that as a fact instead of implying a
 * temporary absence. Both are equally non-indexable, so this is a semantics
 * choice, not an SEO one.
 */

const PLAY_ORIGIN = "https://play.poki2.online";

// Methods that may legitimately be redirected. Everything else is rejected
// explicitly: a POST to a legacy path has no destination, and answering it
// with a 301 would be a lie about where it went.
const REDIRECTABLE = new Set(["GET", "HEAD"]);

// BEGIN GENERATED FALLBACKS
// Generated by tools/gen_worker_fallbacks.py from games.json.
// Do not edit by hand: run the generator instead.
//
// Slugs that play.poki2.online does not serve (`show:false`) but whose
// internal upstream still answers 200. Sending the legacy URL to play
// would 301 into a 404; sending it to the upstream gives the visitor the
// actual game. mobileapp.poki2.online is an internal resource host and
// every one of its pages is noindex,follow, so this does not create an
// indexable duplicate.
const INTERNAL_FALLBACKS = new Map([
  ["herojump", "https://mobileapp.poki2.online/mobile/herojump/"],
  ["jumppydog", "https://mobileapp.poki2.online/mobile/jumppydog/"],
]);
// END GENERATED FALLBACKS

// BEGIN GENERATED GONE
// Generated by tools/gen_worker_gone.py. Do not edit by hand.
//
// Slugs that are dead on every host that could serve them, measured
// 2026-12-04 (mobileapp / m / azgames / play, all 404). Answering them
// with a 301 to play/poki2.online/game/<c>/<slug>/ produces a redirect
// whose destination is a 404, so the worker states the truth instead.
//
// The motox3m variants are here despite a 200 at m.poki2.online: that
// host roots to 404, serves `Disallow: /`, and declares no canonical.
// It is an asset origin, not a site, so it is not a destination.
//
// Entries are LOWERCASE because the worker folds the incoming slug
// with toLowerCase() before testing. It has to: the worker otherwise
// preserves the caller's case (/games/DOGEMINER/ -> /game/d/DOGEMINER/),
// so a case-sensitive set would let /games/dogeminer/ through while
// catching /games/DogeMiner/. Emitting the source spelling here would
// silently disable the whole list — the one slug that is not already
// lowercase is precisely the one that would break it.
const KNOWN_GONE = new Set([
  "dogeminer",
  "impossiblequiz",
  "motox3m",
  "motox3m-pool",
  "motox3m-spooky",
  "motox3m-winter",
  "ns-shaft",
  "vex5",
]);
// END GENERATED GONE

function redirect(location) {
  return new Response(null, {
    status: 301,
    headers: {
      Location: location,
      "X-Worker-Redirect": "true",
      // Legacy shapes are frozen; let the edge and crawlers keep the answer.
      "Cache-Control": "public, max-age=86400",
    },
  });
}

function gone(pathname, why) {
  return new Response(`410 Gone: ${pathname} (${why})\n`, {
    status: 410,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Worker-Gone": "true",
      "Cache-Control": "public, max-age=86400",
    },
  });
}

addEventListener("fetch", (event) => {
  event.respondWith(handle(event.request));
});

async function handle(request) {
  const url = new URL(request.url);
  const pathname = url.pathname || "/";

  if (!REDIRECTABLE.has(request.method)) {
    return new Response("405 Method Not Allowed\n", {
      status: 405,
      headers: {
        Allow: "GET, HEAD",
        "Content-Type": "text/plain; charset=utf-8",
        "X-Worker-Gone": "true",
      },
    });
  }

  // `/games` and `/games/` are the catalogue root, not a game slug. They must
  // be answered before the slug patterns, or `/games/` would normalise to
  // `/games` and be treated as a game called "games".
  if (pathname === "/games" || pathname === "/games/") {
    return redirect(`${PLAY_ORIGIN}/`);
  }

  // Normalise a trailing slash so /games/foo/ and /games/foo behave alike.
  // Only one slash is stripped; deeper paths keep their shape.
  const normalized = pathname.replace(/\/$/, "");

  // Any dot in the tail means a filename, and no file exists under /games/.
  // The old code passed these through to fetch(), which is how a request for
  // /games/anything.css became a 504 instead of an answer.
  if (/^\/games\/[^/]*\.[^/]*$/.test(normalized)) {
    return gone(pathname, "no such file under /games/");
  }

  // Legacy mobile host shape: /games/mobileapp_mobile/<slug>[/...]
  // The sub-path is discarded on purpose — the canonical page has no children.
  const mobile = normalized.match(/^\/games\/mobileapp_mobile\/([^/]+)(?:\/.*)?$/i);
  if (mobile) {
    return redirectToGame(mobile[1]);
  }

  // Plain legacy shape: /games/<slug>
  const plain = normalized.match(/^\/games\/([^/]+)$/i);
  if (plain) {
    return redirectToGame(plain[1]);
  }

  // Deeper paths (/games/page/7, /games/a/b/c) and anything unrecognised.
  // Previously fetched; now answered.
  return gone(pathname, "unrecognised legacy /games/ path");
}

function redirectToGame(rawSlug) {
  const slug = decodeURIComponent(rawSlug);
  if (!slug) {
    return gone("/games/", "empty slug");
  }

  // Two destinations, and the order matters.
  //
  // A slug that `games.json` marks `show:false` has no page on play, so the
  // play redirect 301s into a 404. Two of those slugs nevertheless have a live
  // internal upstream (see the generated block above). The upstream is checked
  // first because building the play URL first would produce a 301 whose
  // Location is a known 404 — measured: /games/jumppydog/ -> 301 ->
  // /game/j/jumppydog/ -> 404.
  //
  // The size of that dead end, measured over 2026-11-04..12-04 on 4 paths that
  // hit these two slugs (/games/<slug>[/] and /games/mobileapp_mobile/<slug>/):
  // 136 requests, of which 67 were 301s and 67 crawler-fetched. Earlier prose
  // in this file said "400 crawler requests"; that number was never measured
  // and is corrected here to the per-path figures in
  // 07-measure/data/games-prefix-30d.json.
  //
  // Known-gone slugs are checked next: for those the play destination is
  // itself a 404, so a 301 would be a redirect to nothing.
  const internal = INTERNAL_FALLBACKS.get(slug);
  if (internal) {
    return redirect(internal);
  }

  // `DogeMiner` is the one slug in the list that is not already lowercase, and
  // the worker otherwise preserves the caller's case verbatim (measured:
  // /games/DOGEMINER/ -> /game/d/DOGEMINER/). So the comparison must fold case,
  // or /games/dogeminer/ would slip past a case-sensitive Set.
  if (KNOWN_GONE.has(slug.toLowerCase())) {
    return gone("/games/" + slug, "slug is dead on every host (see KNOWN_GONE)");
  }

  const char = slug[0].toLowerCase();
  // The category letter is the slug's first character. This is the one thing a
  // declarative _redirects splat cannot do, which is why this worker exists at
  // all: /games/:slug -> /game/:slug/ cannot insert the letter.
  //
  // Everything that reaches here still goes to play, which remains correct for
  // the 219 slugs the roster serves (the roster==200 invariant holds with zero
  // exceptions). The unknown-slug case is unchanged: this worker still does not
  // validate destinations in general, so a slug nobody has measured lands on a
  // play 404 exactly as before. KNOWN_GONE only fixes the ones that were
  // measured — it is not a validator.
  return redirect(`${PLAY_ORIGIN}/game/${char}/${encodeURIComponent(slug)}/`);
}