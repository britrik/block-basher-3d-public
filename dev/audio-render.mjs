#!/usr/bin/env node
// Renders every game sound through the real voice code in headless Chromium and checks it.
// Usage: node dev/audio-render.mjs        Exit code 1 if any check fails.
import { chromium } from 'playwright';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const started = Date.now();

const outDir = mkdtempSync(join(tmpdir(), 'audio-render-'));
let code;
try {
  const result = await build({
    configFile: false,
    root,
    logLevel: 'silent',
    publicDir: false,
    build: {
      write: false,
      outDir,
      emptyOutDir: false,
      minify: false,
      lib: { entry: join(root, 'dev/audio-render.ts'), formats: ['iife'], name: 'AudioRender', fileName: () => 'audio-render.js' },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output ?? []);
  code = outputs.find((o) => o.type === 'chunk')?.code;
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
if (!code) throw new Error('bundle failed');

const browser = await chromium.launch({ headless: true });
let results;
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setContent('<!doctype html><html><body></body></html>');
  await page.addScriptTag({ content: code });
  results = await page.evaluate(() => globalThis.AudioRender.runAll());
  if (errors.length) {
    console.error('Page errors:\n' + errors.join('\n'));
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}

const db = (x) => (x > 0 ? (20 * Math.log10(x)).toFixed(0) : '-inf');
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);

console.log('\nSounds (stereo, 48 kHz, through the full mix bus; ms = call to onset; from onset, RMS windows 0-25-50-100-200-400-800-1600-3200 ms in dBFS)\n');
console.log(`${pad('sound', 26)}${lpad('ms', 4)}${lpad('peak', 6)}${lpad('loud', 7)}  ${pad('RMS over time', 34)}${pad('centroid 10/50/150 ms', 24)}${lpad('<120Hz', 7)}${lpad('dur s', 7)}`);
for (const s of [...results.sounds, ...results.extra]) {
  const c = s.centroid.map((x) => Math.round(x)).join('/');
  console.log(
    `${pad(s.name, 26)}${lpad((s.latency * 1000).toFixed(0), 4)}${lpad(s.peak.toFixed(2), 6)}${lpad(s.loud.toFixed(3), 7)}  ${pad(s.rms.map(db).join(' '), 35)}${pad(c, 24)}`
    + `${lpad((s.below120 * 100).toFixed(0) + '%', 7)}${lpad(s.duration.toFixed(2), 7)}`,
  );
}

console.log('\nChecks\n');
const w1 = Math.max(...results.checks.map((c) => c.name.length)) + 2;
const w2 = Math.max(...results.checks.map((c) => c.measured.length)) + 2;
const w3 = Math.max(...results.checks.map((c) => c.target.length)) + 2;
console.log(`${pad('check', w1)}${pad('measured', w2)}${pad('target', w3)}result`);
for (const c of results.checks) console.log(`${pad(c.name, w1)}${pad(c.measured, w2)}${pad(c.target, w3)}${c.pass ? 'PASS' : 'FAIL'}`);
console.log(`\nHeld whack, 10 s: RMS ${db(results.rapidRepeat.rms)} dBFS, peak ${results.rapidRepeat.peak.toFixed(2)}, limiter gain reduction ${results.rapidRepeat.limiterReduction.toFixed(2)} dB average`);
console.log('');
for (const n of results.notes) console.log(n);
const failed = results.checks.filter((c) => !c.pass).length;
console.log(`\n${results.checks.length - failed}/${results.checks.length} checks pass; analysis ${(results.renderMs / 1000).toFixed(1)} s in page, ${((Date.now() - started) / 1000).toFixed(1)} s in all.`);
if (failed) process.exitCode = 1;
