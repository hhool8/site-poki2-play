#!/usr/bin/env node
/**
 * Run the sidecar's capture_rendered_bodies.mjs without forking it.
 *
 * Problem: the tool does `import puppeteer from 'puppeteer'`. ESM resolves bare
 * specifiers from the SCRIPT's directory, not from cwd and not from NODE_PATH
 * (measured: NODE_PATH=$(pwd)/node_modules still threw ERR_MODULE_NOT_FOUND).
 * The tool lives in the sidecar repo, which has no node_modules; puppeteer is
 * installed in the game repo.
 *
 * Fix: copy the file into the game repo for the duration of the run, so it
 * resolves puppeteer normally, then delete the copy. A copy that is proven
 * byte-identical (sha256 compared before and after) is not a fork — there is
 * still exactly one implementation, and it is the one in the sidecar repo.
 *
 * Usage: node scripts/capture-bodies.cjs --urls FILE --out FILE [--wait ms] [--root DIR]
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const repo = path.join(__dirname, '..');
const tool = path.join(repo, '..', '..', 'SEXTANT', 'sites', 'poki2-online',
  '07-measure', 'tools', 'capture_rendered_bodies.mjs');

if (!fs.existsSync(tool)) {
  console.error(`capture tool not found: ${tool}`);
  process.exit(2);
}

const original = fs.readFileSync(tool);
const tmp = path.join(repo, '.capture-bodies.tmp.mjs');
fs.writeFileSync(tmp, original);

const copyHash = sha(fs.readFileSync(tmp));
if (copyHash !== sha(original)) {
  fs.unlinkSync(tmp);
  console.error('copy is not byte-identical to the sidecar tool; refusing to run');
  process.exit(2);
}

const args = process.argv.slice(2);
const finalArgs = args.includes('--root') ? args : ['--root', path.join(repo, 'dist'), ...args];

let status = 1;
try {
  const r = spawnSync(process.execPath, [tmp, ...finalArgs], { cwd: repo, stdio: 'inherit' });
  status = r.status == null ? 1 : r.status;
} finally {
  fs.unlinkSync(tmp);
}
process.exit(status);