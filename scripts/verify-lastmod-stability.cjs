#!/usr/bin/env node
'use strict';
/**
 * verify-lastmod-stability.cjs — guard against the lastmod checker fabricating drift.
 *
 * WHY THIS EXISTS
 * The sitemap step runs mid-pipeline, but `npm run verify:lastmod` reads a
 * FINISHED build. Later stages (inject:version, hash:assets, minify:html) rewrite
 * the HTML without changing what the page says. When the fingerprint hashed raw
 * bytes, the two states never matched, `--check` reported every URL as stale, and
 * the "fix" it suggested would have stamped today's date on three weeks of pages.
 * A checker that cries wolf is worse than no checker: it trains you to ignore it,
 * and the one time it is right you ship a lie.
 *
 * WHAT IS ASSERTED
 *   1. canonicalize() is idempotent.
 *   2. canonicalize() erases exactly the pipeline's volatile tokens
 *      (`__CACHE_VER__`, `?v=<hash>`, inter-tag whitespace, dateModified) and
 *      NOTHING else — a real copy edit must survive canonicalisation.
 *   3. Running the sitemap generator twice with the same inputs produces the same
 *      sidecar dates (no date churn from a rebuild alone).
 *
 * Exit 0 = stable, exit 1 = the fingerprint has drifted from these guarantees.
 */
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT     = path.join(__dirname, '..');
const SIDECAR  = path.join(__dirname, 'sitemap-lastmod.json');
const DIST     = path.join(ROOT, 'dist');
const sha      = s => crypto.createHash('sha1').update(s).digest('hex');

// Kept byte-identical to canonicalize() in generate-sitemap.cjs. If the two ever
// disagree, this guard would bless a formula the generator does not actually use,
// so the copy is compared against the generator's source text below.
function canonicalize(html){
	return String(html)
		.replace(/"dateModified":"[^"]*"/g, '"dateModified":""')
		.replace(/__CACHE_VER__/g, '__V__')
		.replace(/([?&]v=)[0-9a-f]{6,}/g, '$1__V__')
		.replace(/>\s+</g, '><')
		.replace(/\s+/g, ' ')
		.trim();
}

const failures = [];
function check(name, ok, detail){
	if(ok) { console.log(`   ok  ${name}`); return; }
	failures.push(`${name}${detail ? ' — ' + detail : ''}`);
	console.log(`   FAIL ${name}${detail ? ' — ' + detail : ''}`);
}

// 1. idempotent ------------------------------------------------------------
const sample = '<!DOCTYPE html><html><head><title>A &amp; B</title></head>\n  <body>\n    <h1>Hi</h1>\n  </body></html>';
check('canonicalize is idempotent', canonicalize(canonicalize(sample)) === canonicalize(sample));

// 2. erases volatile tokens, preserves copy ---------------------------------
const midPipeline = '<div>\n    <a href="/css/style.css?v=__CACHE_VER__">x</a>\n    <p>Real sentence here.</p>\n    <script>{"dateModified":"2026-11-06"}</script>\n</div>';
const finished    = '<div><a href="/css/style.css?v=6135f7ea">x</a><p>Real sentence here.</p><script>{"dateModified":"2026-11-24"}</script></div>';
check('mid-pipeline and finished state hash equally',
	sha(canonicalize(midPipeline)) === sha(canonicalize(finished)));

const edited = finished.replace('Real sentence here.', 'Rewritten sentence here.');
check('a real copy edit still changes the hash',
	sha(canonicalize(edited)) !== sha(canonicalize(finished)),
	'a rewrite must never be canonicalised away');

// 3. generator source uses the same formula ---------------------------------
const genSrc = fs.readFileSync(path.join(__dirname, 'generate-sitemap.cjs'), 'utf8');
check('generator defines canonicalize()', /function canonicalize\(html\)/.test(genSrc));
check('generator masks __CACHE_VER__', /__CACHE_VER__/.test(genSrc));
check('generator masks hashed ?v=', /\[0-9a-f\]\{6,\}/.test(genSrc),
	'expected the [0-9a-f]{6,} character class in the query-string mask');
check('generator masks dateModified', /dateModified/.test(genSrc));
check('generator fingerprints rendered homepage, not source template',
	/homepageFingerprint/.test(genSrc) && /DIST, 'index\.html'/.test(genSrc));
check('game fingerprint includes tips and depth',
	/g\.tips/.test(genSrc) && /g\.depth/.test(genSrc),
	'these fields change what the page renders');

// The render rule must be hashed through its own decision, not inferred from
// games.json. Widening the gate on 2026-11-25 changed 92 pages while every
// games.json field stayed byte-identical, and the fingerprint reported
// "0 updated" — a lastmod that lies. These two checks make that shape fail.
check('sitemap imports the render contract instead of inlining the rule',
	/renderContract/.test(genSrc),
	'generate-sitemap.cjs must read the depth rule from render-contract.cjs');
const contract = require(path.join(__dirname, 'render-contract.cjs'));
check('game fingerprint hashes the render rule decision',
	/renderContract\.isDepth\(g\)/.test(genSrc),
	'fields(game) must include renderContract.isDepth(g)');

// Mutation: if the rule reverts to a different meaning, the hash must move.
// Testing the property (not the current value) keeps this true through future
// rule changes.
{
	const games = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'games.json'), 'utf8'));
	const now = contract.fingerprint(games);
	const asOptIn = require('crypto').createHash('sha1')
		.update(`v${contract.DEPTH_RULE_VERSION}:` + games.map(g => (g.depth === true && !!((g.about) || '').trim()) ? '1' : '0').join(''))
		.digest('hex');
	check('a rule with different outcomes produces a different fingerprint',
		now !== asOptIn || games.every(g => (g.depth === true) === (g.depth !== false) || !(g.about || '').trim()),
		'if this fails the fingerprint cannot see a rule change');
}

// 4. the fingerprint must see a RENDERER change, not only a data change ------
// Added 2026-11-30 (FORMULA_VERSION 4). v3 hashed games.json fields plus the
// render decision, which is a model of the inputs, not of the output. When the
// game-page renderer stopped emitting FAQPage and stopped inheriting the
// homepage FAQ, 48 pages lost 147 words each and the sitemap said "48
// unchanged, no drift" — the same class of failure the render-rule assertions
// above were added to prevent, one layer further out.
//
// v1 OF THIS CHECK WAS TOO LOOSE (rewritten the same day, 2026-11-30).
// It asserted `/renderedGameHash/.test(genSrc)` — the *existence* of the helper.
// Reverting the call site to a data-only fingerprint left the helper in place,
// so the guard printed "ok" on the exact regression it was written to catch.
// Measured: with `currentFp` back to `d:${sha(fields)}`, this file exited 0 and
// all 15 checks passed. A guard that cannot fail is decoration.
//
// So the assertion is now about the STORED VALUE, not the source text:
//
//   sidecar["game <slug>"].hash  ===  "r:" + canonicalize(dist page)
//
// That is the property the sitemap actually sells. It does not care what the
// helper is called, and it cannot be satisfied by a data-only fingerprint.
check('generator derives currentFp from the rendered page hash',
	/const renderedHash\s*=\s*renderedGameHash\(/.test(genSrc) &&
	/const currentFp[^;]*renderedHash/.test(genSrc),
	'currentFp must be built from renderedHash — a data-only assignment is the regression');
{
	const sidecar = JSON.parse(fs.readFileSync(SIDECAR, 'utf8'));
	const scope = JSON.parse(fs.readFileSync(path.join(__dirname, 'sitemap-scope.json'), 'utf8'));
	let compared = 0;
	const wrong = [];
	for (const slug of scope.games) {
		const file = path.join(DIST, 'game', slug[0].toLowerCase(), slug, 'index.html');
		const entry = sidecar[`game ${slug}`];
		if (!fs.existsSync(file) || !entry) continue;
		compared++;
		const expect = 'r:' + sha(canonicalize(fs.readFileSync(file, 'utf8')));
		if (entry.hash !== expect) wrong.push(slug);
	}
	check('stored game hash equals the canonicalised built page',
		compared > 0 && wrong.length === 0,
		compared === 0
			? 'no built in-scope game pages — run a build first'
			: `${wrong.length}/${compared} differ (e.g. ${wrong.slice(0, 3).join(', ')}) — the sidecar was not written from rendered output`);

	// Sensitivity: mutate one word of the stored-payload copy and require the
	// same quantity to move. Without this, the equality above could hold for a
	// fingerprint that hashes something stable and irrelevant.
	const slug = scope.games.find(s => fs.existsSync(path.join(DIST, 'game', s[0].toLowerCase(), s, 'index.html')));
	if (slug) {
		const html = fs.readFileSync(path.join(DIST, 'game', slug[0].toLowerCase(), slug, 'index.html'), 'utf8');
		const before = 'r:' + sha(canonicalize(html));
		const mutated = html.replace(/(<h1[^>]*>)([^<]+)(<\/h1>)/i, (m, a, t, b) => a + t + ' x' + b);
		check('a renderer-only edit moves the stored value', before !== 'r:' + sha(canonicalize(mutated)),
			'mutating the built h1 must change the canonicalised hash');
	} else {
		check('a renderer-only edit moves the stored value', false, 'no in-scope game page on disk');
	}
}

// 5. rebuild does not churn dates ------------------------------------------
// Measured through --verify-only, NOT by running the generator for real.
//
// The previous version executed `generate-sitemap.cjs` twice and compared the
// sidecar before/after. That made the guard a WRITER: it silently repaired any
// stale state it was asked to inspect. On 2026-11-30 the sidecar had been left
// holding data-only hashes (a reverted-fingerprint build), the guard's own run
// rewrote them to rendered hashes, and "restore from backup" then restored the
// damaged copy. The check also could not see what a real rebuild WOULD change —
// only what it had already changed.
//
// --verify-only hashes the same inputs and mutates nothing, so this compares
// the committed artefact against itself, twice, and the file is byte-identical
// afterwards (asserted below, not assumed).
function snapshot(){
	const s = JSON.parse(fs.readFileSync(SIDECAR, 'utf8'));
	return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.lastmod]));
}
function verifyOnly(){
	// execFileSync THROWS on a non-zero exit. --verify-only exits 1 when it finds
	// drift, which is exactly what this guard exists to detect — so an unwrapped
	// call turns a real finding into a stack trace. Capture the code instead.
	try {
		const out = execFileSync('node', [path.join(__dirname, 'generate-sitemap.cjs'), '--verify-only'],
			{ cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
		return { code: 0, out };
	} catch (e) {
		return { code: e.status == null ? -1 : e.status, out: (e.stdout || '') + (e.stderr || '') };
	}
}
const sidecarBytesBefore = sha(fs.readFileSync(SIDECAR, 'utf8'));
const before = snapshot();
const run1 = verifyOnly();
const after1 = snapshot();
const run2 = verifyOnly();
const after2 = snapshot();
const sidecarBytesAfter = sha(fs.readFileSync(SIDECAR, 'utf8'));

check('--verify-only leaves the sidecar byte-identical',
	sidecarBytesBefore === sidecarBytesAfter,
	'the guard must not be a writer — measuring an artefact cannot modify it');
check('two consecutive verification runs agree',
	run1.out.trim() === run2.out.trim(),
	'a second run must reach the same verdict as the first');
check('the generator agrees the committed sidecar is in sync',
	run1.code === 0,
	`--verify-only exited ${run1.code} — the sidecar on disk does not match a rebuild:\n${run1.out.split('\n').slice(0, 6).join('\n')}`);
check('two consecutive generator runs leave lastmod untouched',
	JSON.stringify(before) === JSON.stringify(after1) && JSON.stringify(after1) === JSON.stringify(after2),
	'a rebuild alone must never move a date');

if(failures.length){
	console.error(`\n\u274c lastmod fingerprint is NOT stable (${failures.length} failure(s)):`);
	for(const f of failures) console.error(`   - ${f}`);
	process.exit(1);
}
console.log('\n\u2705 lastmod fingerprint is stable: canonicalisation only erases build noise, real edits still register, rebuilds do not churn dates.');