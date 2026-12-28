// Throwaway harness: node dev/friends-shot.mjs [--only a,b] [--size 600] [--sheet name|a,b,c] [--cell 300] [--cols 6]
//   [--strips a,b] [--info] [--abuse] [--list] [--dir sub] [--out file]
// Serves the repo with Vite, renders the friends in Chromium (SwiftShader) and writes PNGs to shots/mammals/.
// Named sheets: capybara, leopard, motion, dragon (when src/render/friends/dragon.ts exists).
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';


const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const outDir = join(root, 'shots', 'mammals', opt('--dir') ?? '');
mkdirSync(outDir, { recursive: true });
const size = Number(opt('--size') ?? 600);
const cell = Number(opt('--cell') ?? 300);

const SHEETS = {
  capybara: {
    cols: 6,
    list: [
      'capy-front', 'capy-three', 'capy-side', 'capy-back', 'capy-top', 'capy-face',
      'capy-rest-near', 'capy-potter-near', 'capy-trot-near', 'capy-run-near', 'capy-wait-near', 'capy-nearBack',
      'capy-bop-near', 'capy-bopHop-near', 'capy-bounce-near', 'capy-hop-near', 'capy-hopDown-near', 'capy-turn',
      'capy-rest-far', 'capy-potter-far', 'capy-trot-far', 'capy-run-far', 'capy-wait-far', 'capy-farSide',
      'capy-bop-far', 'capy-bounce-far', 'capy-hop-far', 'capy-low', 'capy-low-far', 'capy-wait-pov',
      'capy-v0-face', 'capy-v1-face', 'capy-v2-face', 'capy-v3-face', 'capy-v4-face', 'capy-bop-face',
      'capy-family', 'lineup',
    ],
  },
  leopard: {
    cols: 6,
    list: [
      'leop-front', 'leop-three', 'leop-side', 'leop-back', 'leop-top', 'leop-face',
      'leop-rest-near', 'leop-potter-near', 'leop-trot-near', 'leop-run-near', 'leop-pounce-near', 'leop-land-near',
      'leop-bop-near', 'leop-bopHop-near', 'leop-bounce-near', 'leop-hop-near', 'leop-nearBack', 'leop-turn',
      'leop-rest-far', 'leop-potter-far', 'leop-run-far', 'leop-pounce-far', 'leop-bop-far', 'leop-farSide',
      'leop-rest-side', 'leop-run-side', 'leop-pounce-side', 'leop-low', 'leop-low-far', 'leop-stand-face',
      'leop-v1-face', 'leop-v2-face', 'leop-bounce-face', 'lineup',
    ],
  },
  /** The art director's close-up measure; render at --cell 560. */
  faces: {
    cols: 3,
    list: ['capy-face', 'capy-three', 'capy-front', 'leop-face', 'leop-three', 'leop-trot-near'],
  },
  /** Poses to check after a looks change. */
  checks: {
    cols: 6,
    list: [
      'capy-rest-near', 'capy-bopHop-face', 'capy-wait-pov', 'capy-loaf-lowface', 'capy-run-side', 'capy-low',
      'leop-rest-near', 'leop-bounce-face', 'leop-wait-pov', 'leop-rest-lowface', 'leop-run-side', 'leop-low',
    ],
  },
  dragon: {
    cols: 6,
    list: ['drag-front', 'drag-three', 'drag-side', 'drag-back', 'drag-face', 'drag-rest-near', 'drag-rest-far', 'drag-bop-near', 'drag-low', 'lineup'],
  },
};

const server = await createServer({ root, logLevel: 'error', server: { port: 5207, strictPort: false, hmr: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes('GPU stall')) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`${base}dev/friends.html`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
  const save = (name, url) => writeFileSync(join(outDir, `${name.replace(/\.png$/, '')}.png`), Buffer.from(url.split(',')[1], 'base64'));
  const kinds = await page.evaluate(() => window.__kinds());
  console.log('kinds', kinds.join(' '));
  if (args.includes('--list')) console.log((await page.evaluate(() => window.__names())).join(' '));
  if (args.includes('--info')) console.log(JSON.stringify(await page.evaluate(() => window.__info()), null, 1));
  if (args.includes('--abuse')) console.log('abuse', JSON.stringify(await page.evaluate(() => window.__abuse())));
  for (const n of opt('--only')?.split(',') ?? []) {
    const t0 = Date.now();
    save(n, await page.evaluate(([n, s]) => window.__shot(n, s, s), [n, size]));
    console.log(`${n} ${Date.now() - t0} ms`);
  }
  const sheetArg = opt('--sheet');
  if (sheetArg) {
    for (const name of sheetArg.split('+')) {
      const named = SHEETS[name];
      const known = await page.evaluate(() => window.__names());
      const list = (named ? named.list : name.split(',')).filter((n) => known.includes(n));
      const cols = Number(opt('--cols') ?? named?.cols ?? 6);
      const t0 = Date.now();
      save(opt('--out') ?? (named ? name : 'pick'), await page.evaluate(([l, c, k]) => window.__sheet(l, c, k), [list, cell, cols]));
      console.log(`sheet ${name}: ${list.length} cells, ${Date.now() - t0} ms`);
    }
  }
  const stripArg = opt('--strips');
  if (stripArg) {
    const all = await page.evaluate(() => window.__stripNames());
    const list = stripArg === 'all' ? all : stripArg.split(',').filter((n) => all.includes(n));
    const t0 = Date.now();
    save(opt('--out') ?? (stripArg === 'all' ? 'motion' : 'strip'), await page.evaluate(([l, c]) => window.__strips(l, c), [list, Number(opt('--cell') ?? 200)]));
    console.log(`strips ${list.length} rows, ${Date.now() - t0} ms`);
  }
} finally {
  await browser.close();
  await server.close();
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
