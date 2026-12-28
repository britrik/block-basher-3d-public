#!/usr/bin/env node
// Photographs the stumble after running into a tree. Usage: node dev/bonk-strip.mjs <outDir> [face|back]
// Run `npm run build` first. Crops close on him, one picture every few steps.
import { chromium } from 'playwright';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'shots/bonk');
const face = process.argv[3] !== 'back';
mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer((request, response) => {
  const file = join(resolve('dist'), new URL(request.url, 'http://x').pathname.replace(/\/$/, '/index.html').replaceAll('..', ''));
  if (!existsSync(file) || !statSync(file).isFile()) return void response.writeHead(404).end();
  response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  page.on('pageerror', error => console.log('ERROR', error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?debug`);
  await page.waitForFunction(() => window.__game, null, { timeout: 60_000 });
  await page.evaluate(turned => {
    const g = window.__game;
    g.start();
    const t = g.sim.world.trees.filter(tree => tree.trunkHeight > 3).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
    const yaw = Math.atan2(t.x, t.z);
    g.teleport(t.x - Math.sin(yaw) * 6, null, t.z - Math.cos(yaw) * 6, yaw);
    g.input({}); g.step(60); g.input({ moveY: 1 });
    for (let i = 0; i < 90 && !g.sim.player.dizzy; i += 1) g.step(1);
    if (turned) { g.input({ lookX: 2.5, lookY: -0.2 }); g.step(1); }
  }, face);
  for (let i = 0; i < 12; i += 1) {
    // A whisper of look keeps the camera where it was put.
    await page.evaluate(([turned, n]) => { const g = window.__game; for (let k = 0; k < n; k += 1) { g.input({ lookX: turned ? 1e-5 : 0 }); g.step(1); } }, [face, i ? 15 : 4]);
    await page.screenshot({ path: join(out, `${String(i).padStart(2, '0')}.png`), clip: { x: 400, y: 230, width: 400, height: 400 } });
  }
} finally {
  await browser.close();
  server.close();
}
