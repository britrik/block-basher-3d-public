#!/usr/bin/env node
// Verifies that title warm-up covers every programme used during representative play.
import { chromium } from 'playwright';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

const dist = resolve('dist');
if (!existsSync(join(dist, 'index.html'))) throw new Error('dist/index.html is missing: run npm run build first');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  let file = normalize(join(dist, pathname));
  if (file !== dist && !file.startsWith(dist + sep)) return void response.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) return void response.writeHead(404).end();
  response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
});
await new Promise((resolveReady) => server.listen(0, '127.0.0.1', resolveReady));

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const errors = [];
let before = 0;
let after = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/?debug`);
  await page.waitForFunction(() => window.__game?.stats().warmed === true, null, { timeout: 60_000 });
  before = await page.evaluate(() => window.__game.stats().programs);
  await page.evaluate(() => {
    const g = window.__game;
    g.start();
    g.input({});

    // Whacks and every target material, including all five gongs and the festival transition.
    const kinds = ['puffball', 'tree', 'boulder', 'crystal', 'floater'];
    for (const kind of kinds) {
      const target = g.sim.targets.find(candidate => candidate.def.kind === kind && candidate.alive);
      if (!target) continue;
      const p = target.def.pos;
      g.teleport(p.x, p.y + (kind === 'floater' ? 0 : 0.05), p.z - 1.8, 0);
      g.input({ whack: true }); g.step(5); g.input({}); g.step(4);
    }
    for (const target of g.sim.targets.filter(candidate => candidate.def.kind === 'gong')) {
      const p = target.def.pos;
      g.teleport(p.x, p.y + 0.05, p.z - 1.8, 0);
      g.input({ whack: true }); g.step(5); g.input({}); g.step(4);
    }

    // Glide, then a fast landing which triggers the slam path.
    g.teleport(0, 35, 0, 0);
    g.input({ jump: true }); g.step(2); g.input({}); g.step(2);
    g.input({ jump: true }); g.step(2); g.input({ moveY: 1 }); g.step(20);
    const player = g.sim.player;
    player.mode = 'air'; player.pos.y = 20; player.vel.x = 0; player.vel.y = -38; player.vel.z = 0;
    g.input({}); g.step(80);
    player.festival = 25;
    g.step(30);
  });

  // Toys: walks up to one of each kind and whacks it, bounces on a jelly and a drum,
  // then rides the dragon and breathes on one of each flying kind.
  const toys = await page.evaluate(() => {
    const g = window.__game;
    const player = g.sim.player;
    const seen = { whacked: [], breathed: [], bounced: [], finales: [] };
    const stop = g.listen(events => {
      for (const event of events) if (event.type === 'toy' && event.action === 'finale') seen.finales.push(event.kind);
    });
    const first = kind => g.sim.toys.find(toy => toy.kind === kind);
    const faceFrom = (toy, back) => {
      const a = Math.atan2(-toy.pos.x, -toy.pos.z) + 0.35;
      const x = toy.pos.x + Math.sin(a) * back;
      const z = toy.pos.z + Math.cos(a) * back;
      return { x, z, yaw: Math.atan2(toy.pos.x - x, toy.pos.z - z) };
    };
    player.festival = 0;
    for (const kind of ['drum', 'bellflower', 'jelly', 'melon', 'lantern', 'popcorn', 'cloud', 'puffer']) {
      const toy = first(kind);
      if (!toy) continue;
      const ground = kind === 'drum' || kind === 'bellflower' || kind === 'jelly' || kind === 'melon';
      const at = faceFrom(toy, ground ? 2.6 : 2.4);
      g.teleport(at.x, ground ? null : toy.pos.y - 0.9, at.z, at.yaw);
      g.input({}); g.step(ground ? 30 : 2);
      const before = toy.sinceWhack;
      g.input({ whack: true }); g.step(3); g.input({}); g.step(40);
      if (toy.sinceWhack < before) seen.whacked.push(kind);
    }
    for (const kind of ['jelly', 'drum']) {
      const toy = first(kind);
      if (!toy) continue;
      g.teleport(toy.pos.x + 0.1, toy.pos.y + 7, toy.pos.z + 0.1, 0);
      g.input({}); g.step(50);
      if (player.pos.y > toy.pos.y + 2) seen.bounced.push(kind);
      g.step(60);
    }
    const dragon = g.sim.friends.find(friend => friend.kind === 'dragon');
    if (dragon) {
      const yaw = dragon.yaw + Math.PI;
      g.teleport(dragon.pos.x - Math.sin(yaw) * 2.6, dragon.pos.y + 0.05, dragon.pos.z - Math.cos(yaw) * 2.6, yaw);
      g.input({}); g.step(12);
      g.input({ jump: true }); g.step(4); g.input({}); g.step(60);
      // One of each other flying kind, then every lantern, so the lantern show plays.
      const flying = [first('popcorn'), first('cloud'), first('puffer'), ...g.sim.toys.filter(toy => toy.kind === 'lantern')];
      for (const toy of flying) {
        if (!toy) continue;
        const kind = toy.kind;
        // A breath can fall short from a standing start, so up to three passes.
        for (let pass = 0; pass < 3 && player.riding >= 0; pass += 1) {
          const a = Math.atan2(-toy.pos.x, -toy.pos.z) + 0.5;
          player.pos.x = toy.pos.x + Math.sin(a) * 15;
          player.pos.z = toy.pos.z + Math.cos(a) * 15;
          player.pos.y = toy.pos.y + 0.5;
          player.yaw = Math.atan2(toy.pos.x - player.pos.x, toy.pos.z - player.pos.z);
          player.vel.x = Math.sin(player.yaw) * 10; player.vel.y = 0; player.vel.z = Math.cos(player.yaw) * 10;
          g.input({}); g.step(30);
          const before = toy.sinceFire;
          g.input({ whack: true }); g.step(3); g.input({}); g.step(45);
          if (toy.sinceFire < before) { if (!seen.breathed.includes(kind)) seen.breathed.push(kind); break; }
        }
      }
    }
    // Every drum in turn for the drum fill, seen from close by.
    if (player.riding >= 0) { g.input({ jump: true }); g.step(2); g.input({}); g.step(240); }
    for (const drum of g.sim.toys.filter(toy => toy.kind === 'drum')) {
      const at = faceFrom(drum, 2.6);
      g.teleport(at.x, null, at.z, at.yaw);
      g.input({}); g.step(20);
      g.input({ whack: true }); g.step(3); g.input({}); g.step(10);
    }
    g.step(90);
    stop();
    return seen;
  });
  console.log(`toys whacked: ${toys.whacked.join(', ') || 'none'}`);
  console.log(`toys bounced on: ${toys.bounced.join(', ') || 'none'}`);
  console.log(`toys breathed on: ${toys.breathed.join(', ') || 'none'}`);
  console.log(`toy finales: ${toys.finales.join(', ') || 'none'}`);
  if (toys.whacked.length < 8 || toys.breathed.length < 4 || toys.bounced.length < 2 || toys.finales.length < 2) {
    errors.push('not every toy kind was reached');
  }
  await page.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
  after = await page.evaluate(() => window.__game.stats().programs);
} finally {
  await browser.close();
  server.close();
}

console.log(`programmes before: ${before}`);
console.log(`programmes after:  ${after}`);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
if (after !== before) {
  console.error(`warm-up missed ${after - before} programme(s)`);
  process.exitCode = 1;
}
