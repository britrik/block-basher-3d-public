#!/usr/bin/env node
// Captures named scenes of the built game through the ?debug hook.
// Usage: node scripts/shot.mjs <outDir> [--only name] [--size WxH] [--touch]
// Interface scenes: title, title-settings, hints, hint-glide, hint-dive, hint-swoop, playing, paused, touch-portrait,
// touch-stick, paused-portrait, touch-landscape, paused-landscape, title-narrow, narrow, paused-narrow,
// tablet, paused-tablet.
// Builds nothing: run `npm run build` first. Serves dist/ itself and draws in Playwright's Chromium
// (software WebGL via SwiftShader); `npx playwright install chromium` fetches it once.
import { chromium } from 'playwright';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

const BUDGET_MS = 150_000;
const started = Date.now();
const args = process.argv.slice(2);
const outDir = args[0] && !args[0].startsWith('--') ? resolve(args[0]) : null;
if (!outDir) {
  console.error('Usage: node scripts/shot.mjs <outDir> [--only name] [--size WxH] [--touch]');
  process.exit(2);
}
const flag = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const only = flag('--only');
const sizeArg = flag('--size') ?? '1280x720';
const touch = args.includes('--touch');
const [width, height] = sizeArg.split('x').map(Number);
if (!(width > 0 && height > 0)) {
  console.error(`Bad --size ${sizeArg}`);
  process.exit(2);
}

const dist = resolve('dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/index.html is missing: run `npm run build` first.');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
};
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  let file = normalize(join(dist, path));
  if (file !== dist && !file.startsWith(dist + sep)) {
    response.writeHead(403).end();
    return;
  }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  createReadStream(file).pipe(response);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}/?debug`;

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

const problems = [];
const watchdog = setTimeout(() => {
  console.error(`Over the ${BUDGET_MS / 1000} s budget; giving up.`);
  process.exit(1);
}, BUDGET_MS);

// World coordinates of each place, with the yaw he faces. forward(yaw) = (sin yaw, 0, cos yaw).
// Each scene gets the debug hook runner and the page, for presses the hook cannot make.
const touchPress = (page, selector, id, dx = 0, dy = 0) => page.evaluate(({ selector, id, dx, dy }) => {
  const target = typeof selector === 'string' ? document.querySelector(selector) : null;
  const rect = target ? target.getBoundingClientRect() : null;
  const x = rect ? rect.left + rect.width / 2 : 70;
  const y = rect ? rect.top + rect.height / 2 : window.innerHeight - 110;
  const node = target ?? document.querySelector('#surface');
  const init = { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: id === 1, clientX: x, clientY: y };
  node.dispatchEvent(new PointerEvent('pointerdown', init));
  if (dx || dy) node.dispatchEvent(new PointerEvent('pointermove', { ...init, clientX: x + dx, clientY: y + dy }));
}, { selector, id, dx, dy });

const scenes = {
  async title(game) {
    await game((g) => g.step(120));
  },
  async 'title-narrow'(game) {
    await game((g) => g.step(120));
  },
  async 'title-settings'(game, page) {
    await game((g) => g.step(30));
    await page.click('.bb-gear');
  },
  async hints(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(0, null, 0, 0); g.step(150); });
  },
  async 'hint-glide'(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(-20, 40, -30, 0.4); g.step(75); });
  },
  async 'hint-dive'(game) {
    await game((g) => {
      g.start();
      g.teleport(-20, 60, -30, 0.4);
      g.input({});
      g.step(20);
      g.input({ jump: true });
      g.step(2);
      g.input({});
      g.step(60);
    });
  },
  async 'hint-swoop'(game) {
    await game((g) => { g.input({ moveY: 1 }); g.step(40); });
  },
  async playing(game) {
    // Ring the first gong, then bash the spawn ring of puffballs one by one for a chain of 7 or so.
    await game((g) => {
      g.start();
      g.input({});
      g.teleport(0, null, 40.6, 0);
      g.step(20);
      g.input({ whack: true });
      g.step(4);
      g.input({});
      g.step(20);
      const ring = g.sim.targets
        .filter((t) => t.def.kind === 'puffball' && t.alive && Math.hypot(t.def.pos.x, t.def.pos.z) < 7)
        .slice(0, 6);
      for (const target of ring) {
        const { x, z } = target.def.pos;
        const d = Math.hypot(x, z) || 1;
        g.teleport(x - (x / d) * 1.6, null, z - (z / d) * 1.6, Math.atan2(x, z));
        g.step(6);
        g.input({ whack: true });
        g.step(4);
        g.input({});
        g.step(18);
      }
      g.teleport(0, null, 0, 0);
      g.step(8);
    });
  },
  async paused(game) {
    await game((g) => { g.start(); g.input({}); g.step(10); g.pause(); });
  },
  async narrow(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(0, null, 0, 0); g.step(150); });
  },
  async tablet(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(0, null, 0, 0); g.step(150); });
  },
  async 'touch-stick'(game, page) {
    await game((g) => { g.resume(); g.input(null); g.step(5); });
    await touchPress(page, null, 1, 18, -46);
    await touchPress(page, '.bb-touch-whack', 2);
    await game((g) => g.step(20));
  },
  async 'paused-portrait'(game) {
    await game((g) => g.pause());
  },
  async 'paused-landscape'(game) {
    await game((g) => g.pause());
  },
  async 'paused-narrow'(game) {
    await game((g) => g.pause());
  },
  async 'paused-tablet'(game) {
    await game((g) => g.pause());
  },
  async spawn(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(0, null, 0, 0); g.step(70); });
  },
  async whack(game) {
    await game((g) => {
      g.start();
      g.teleport(0, null, 0, 0);
      g.step(40);
      g.input({ whack: true });
      g.step(2);
      g.input({});
      g.step(7);
    });
  },
  async ridge(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(3, null, 112, Math.PI); g.step(70); });
  },
  async dive(game) {
    await game((g) => {
      g.start();
      g.teleport(3, null, 110, Math.PI);
      g.step(30);
      g.input({ jump: true });
      g.step(2);
      g.input({ moveY: 1 });
      g.step(20);
      g.input({ moveY: 1, jump: true });
      g.step(2);
      g.input({ moveY: 1 });
      g.step(55);
    });
  },
  async island(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(30, 40.7, 58, Math.PI * 0.8); g.step(70); });
  },
  async grove(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(-14, null, -62, Math.PI * 1.1); g.step(70); });
  },
  async gully(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(-62, null, 30, -Math.PI / 2); g.step(70); });
  },
  async jungle(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(42, null, 12, Math.PI / 2); g.step(70); });
  },
  async 'touch-portrait'(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(0, null, 0, 0); g.step(150); });
  },
  async 'touch-landscape'(game) {
    await game((g) => { g.start(); g.input({}); g.teleport(0, null, 0, 0); g.step(150); });
  },
};

const pages = [
  { names: ['title', 'title-settings'], width, height, touch },
  { names: ['hints', 'hint-glide', 'hint-dive', 'hint-swoop', 'playing', 'spawn', 'whack', 'ridge', 'dive', 'island', 'grove', 'gully', 'jungle', 'paused'], width, height, touch },
  { names: ['touch-portrait', 'touch-stick', 'paused-portrait'], width: 390, height: 844, touch: true },
  { names: ['touch-landscape', 'paused-landscape'], width: 844, height: 390, touch: true },
  { names: ['title-narrow', 'narrow', 'paused-narrow'], width: 320, height: 568, touch: true },
  { names: ['tablet', 'paused-tablet'], width: 1280, height: 800, touch: true },
];
// Interface layers fade in over about half a second; let them settle before the picture.
const SETTLE_MS = 1200;
if (only && !Object.hasOwn(scenes, only)) {
  console.error(`Unknown scene ${only}. Scenes: ${Object.keys(scenes).join(', ')}`);
  process.exit(2);
}

let failed = false;
try {
  for (const plan of pages) {
    const names = plan.names.filter((name) => !only || name === only);
    if (names.length === 0) continue;
    const context = await browser.newContext({
      viewport: { width: plan.width, height: plan.height },
      deviceScaleFactor: plan.touch ? 2 : 1,
      hasTouch: plan.touch,
      isMobile: plan.touch,
    });
    const page = await context.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`console: ${message.text()}`);
    });
    page.on('pageerror', (error) => problems.push(`page: ${error.message}`));
    await page.goto(url);
    await page.waitForFunction(() => Boolean(window.__game), null, { timeout: 30_000 });
    const game = (fn) => page.evaluate(`(${fn.toString()})(window.__game)`);
    for (const name of names) {
      const t0 = Date.now();
      await scenes[name](game, page);
      // Software WebGL can stall the page for seconds after new effects first draw; fades start after that.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await page.waitForTimeout(SETTLE_MS);
      const file = join(outDir, `${name}.png`);
      await page.screenshot({ path: file });
      const stats = await page.evaluate(() => window.__game.stats());
      console.log(`${name.padEnd(16)} ${String(Date.now() - t0).padStart(5)} ms  calls ${stats.drawCalls}  tris ${stats.triangles}  ${stats.playerMode} ${stats.speed} m/s`);
    }
    await context.close();
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  clearTimeout(watchdog);
  await browser.close();
  server.close();
}

for (const problem of problems) console.error(problem);
console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exit(failed || problems.length > 0 ? 1 : 0);
