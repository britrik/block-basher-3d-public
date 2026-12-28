// Throwaway harness: node dev/dragon-shot.mjs [--only a,b] [--size 700] [--sheet a,b --cols 4 --cell 360 --out name]
//   [--final] [--info] [--stress] [--probe scene] [--contact scene] [--limbs all|a,b]
// Serves the repo with Vite, renders the dragon in Chromium (SwiftShader) and writes PNGs to shots/dragon/.
// --final writes the three review sheets: dragon.png, ride.png and motion.png.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';


const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const outDir = join(root, 'shots', 'dragon');
mkdirSync(outDir, { recursive: true });
const size = Number(opt('--size') ?? 700);

const FINAL = {
  face: { cols: 4, cell: 400, names: [
    'asleep_faceFront', 'asleep_faceThree', 'asleep_faceSide', 'happy_faceThree',
    'awake_faceFront', 'awake_faceThree', 'awake_faceSide', 'fire_faceThree'] },
  dragon: { cols: 4, cell: 380, names: [
    'sit_front', 'sit_three', 'sit_side', 'sit_back', 'awake_front', 'awake_three', 'awake_side', 'sit_violet',
    'fly_three', 'fly_side', 'fly_front', 'fly_back', 'fly_top', 'fly_below', 'fly_violet', 'sit_lowTier',
    'dive_three', 'bank_back', 'sky40', 'skyBehind'] },
  ride: { cols: 3, cell: 520, names: [
    'ride_back', 'ride_bank', 'ride_bankL', 'ride_climb', 'ride_dive', 'ride_chargeB',
    'ride_backZ', 'ride_side', 'ride_front', 'ride_charge', 'ride_fire', 'ride_violet'] },
  motion: { cols: 6, cell: 300, names: [
    'climb0', 'climb1', 'climb2', 'climb3', 'climb4', 'climb5',
    'climbF0', 'climbF1', 'climbF2', 'climbF3', 'climbF4', 'climbF5',
    'rideBeat0', 'rideBeat1', 'rideBeat2', 'rideBeat3', 'rideBeat4', 'rideBeat5',
    'fire0', 'fire1', 'fire2', 'fire3', 'fire4', 'fire5',
    'bop0', 'bop1', 'bop2', 'bop3', 'bop4', 'bop5',
    'takeoff0', 'takeoff1', 'takeoff2', 'takeoff3', 'takeoff4', 'takeoff5',
    'land0', 'land1', 'land2', 'land3', 'land4', 'land5',
    'breath0', 'breath1', 'breath2', 'breath3', 'fireFace', 'bopFace'] },
};

// Poses for the paw-to-leg probe: sit, walk (take-off and landing steps), fly, ride, fire, hop and bop.
const LIMB_SCENES = ['sit_front', 'asleep_faceFront', 'awake_side', 'takeoff1', 'takeoff3', 'land3', 'land5', 'fly_side',
  'dive_three', 'climb3', 'ride_side', 'ride_charge', 'ride_fire', 'ride_sit', 'fire3', 'bop1', 'bop2', 'bop4', 'happy_faceThree'];

const server = await createServer({ root, logLevel: 'error', server: { port: 5198, strictPort: false, hmr: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes('GPU stall')) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`${base}dev/dragon.html`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  const save = (name, url) => writeFileSync(join(outDir, `${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
  if (args.includes('--info')) console.log(JSON.stringify(await page.evaluate(() => window.__info())));
  if (args.includes('--stress')) console.log(JSON.stringify(await page.evaluate(() => window.__stress())));
  if (opt('--contact')) for (const [k, v] of Object.entries(await page.evaluate((n) => window.__contact(n), opt('--contact')))) console.log(k, v.join(' '));
  if (opt('--limbs')) {
    // Nearest paw-to-leg vertex distance in metres: armL-pawL armR-pawR thighL-footL thighR-footR.
    const gaps = await page.evaluate((n) => window.__limbs(n), opt('--limbs') === 'all' ? LIMB_SCENES : opt('--limbs').split(','));
    for (const [k, v] of Object.entries(gaps)) console.log('limbs', k.padEnd(18), v.join(' '));
  }
  if (opt('--probe')) console.log(JSON.stringify(await page.evaluate((n) => window.__probe(n), opt('--probe'))));
  for (const n of opt('--only')?.split(',') ?? []) {
    save(n, await page.evaluate(([n, s]) => window.__shot(n, s, s), [n, size]));
    console.log(n);
  }
  if (opt('--sheet')) {
    const list = opt('--sheet').split(',');
    const cols = Number(opt('--cols') ?? 4), cell = Number(opt('--cell') ?? 360);
    save(opt('--out') ?? 'pick', await page.evaluate(([l, c, k]) => window.__sheet(l, c, k), [list, cell, cols]));
    console.log('sheet');
  }
  if (args.includes('--final')) {
    for (const [name, s] of Object.entries(FINAL)) {
      save(name, await page.evaluate(([l, c, k]) => window.__sheet(l, c, k), [s.names, s.cell, s.cols]));
      console.log(name);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
