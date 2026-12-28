// Throwaway harness: node dev/sloth-shot.mjs [--only a,b] [--size 1024] [--no-sheet] [--dir sub]
// Serves the repo with Vite, renders the sloth in Chromium (SwiftShader) and writes PNGs to shots/sloth/.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';


const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const outDir = join(root, 'shots', 'sloth', opt('--dir') ?? '');
mkdirSync(outDir, { recursive: true });
const only = opt('--only')?.split(',');
const size = Number(opt('--size') ?? 900);
const noSheet = args.includes('--no-sheet');

const server = await createServer({ root, logLevel: 'error', server: { port: 5199, strictPort: false, hmr: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes('GPU stall')) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`${base}dev/sloth.html`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  const save = (name, url) => writeFileSync(join(outDir, `${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
  console.log(JSON.stringify(await page.evaluate(() => window.__info())));
  if (args.includes('--tip')) console.log(JSON.stringify(await page.evaluate(() => window.__tipPath())));
  if (args.includes('--probe')) for (const t of [0.02, 0.07, 0.12, 0.17, 0.22]) console.log(t, JSON.stringify(await page.evaluate((t) => window.__probe(t), t)));
  if (args.includes('--feet')) for (const r of await page.evaluate(() => window.__feet(9))) console.log(r.join(' '));
  const names = await page.evaluate(() => window.__names());
  const singles = only ?? ['front', 'three', 'back', 'face', 'run1', 'swing2', 'glideBack', 'glideFront', 'dive', 'yawn'];
  for (const n of singles) {
    const t0 = Date.now();
    save(n, await page.evaluate(([n, s]) => window.__shot(n, s, s), [n, size]));
    console.log(`${n} ${Date.now() - t0} ms`);
  }
  if (opt('--sheet')) {
    save('pick', await page.evaluate(([list, c]) => window.__sheet(list, c, 4), [opt('--sheet').split(','), Number(opt('--cell') ?? 400)]));
    console.log('pick');
  }
  if (!only && !noSheet) {
    const sheetNames = names;
    save('sheet', await page.evaluate(([list]) => window.__sheet(list, 300, 6), [sheetNames]));
    console.log('sheet');
  }
} finally {
  await browser.close();
  await server.close();
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
