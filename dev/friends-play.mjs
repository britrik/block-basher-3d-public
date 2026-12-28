#!/usr/bin/env node
// Plays the built game with the animals and photographs it. Usage: node dev/friends-play.mjs <outDir> [--only a,b]
// Run `npm run build` first. Prints draw calls and triangles with each picture.
import { chromium } from 'playwright';
import { execSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'shots/play');
const onlyAt = process.argv.indexOf('--only');
const only = onlyAt > 0 ? process.argv[onlyAt + 1].split(',') : null;
mkdirSync(out, { recursive: true });
const port = 4400 + Math.floor(Math.random() * 400);
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: 'ignore', detached: true });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

const helpers = () => {
  const g = window.__game;
  window.h = {
    g,
    /** Stands the player `back` metres from an animal, facing it. */
    face(id, back, side = 0) {
      const f = g.sim.friends[id];
      const yaw = f.yaw + Math.PI + side;
      g.teleport(f.pos.x - Math.sin(yaw) * back, f.pos.y + 0.05, f.pos.z - Math.cos(yaw) * back, yaw);
      g.input({});
      g.step(12);
    },
    whack() { g.input({ whack: true }); g.step(3); g.input({}); },
    mount(id) { window.h.face(id, 2.6); g.input({ jump: true }); g.step(4); g.input({}); g.step(40); },
    bonk(n) {
      const t = g.sim.world.trees.filter(t => t.trunkHeight > 3).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
      const yaw = Math.atan2(t.x, t.z);
      g.teleport(t.x - Math.sin(yaw) * 6, null, t.z - Math.cos(yaw) * 6, yaw);
      g.input({}); g.step(20); g.input({ moveY: 1 });
      for (let i = 0; i < 90 && !g.sim.player.dizzy; i += 1) g.step(1);
      g.input({}); g.step(n);
    },
    run(n, moveX = 0) { g.input({ moveY: 1, moveX }); g.step(n); },
  };
};
const ALL = {
  meadow: () => { h.g.teleport(0, null, 2, 0); h.g.input({}); h.g.step(200); },
  capyFace: () => { h.face(1, 4); h.g.step(60); },
  capyBop: () => { h.face(1, 2.4); h.whack(); h.g.step(10); },
  parade: () => { for (const id of [0, 1, 2]) { h.face(id, 2); h.whack(); h.g.step(25); } h.g.teleport(0, null, -4, 0); h.run(150, 0.25); },
  paradeStop: () => { for (const id of [0, 1, 2]) { h.face(id, 2); h.whack(); h.g.step(25); } h.run(110, 0.5); h.g.input({}); h.g.step(120); },
  leopardFace: () => { h.face(5, 4); h.g.step(60); },
  leopardRun: () => { h.face(5, 2.4); h.whack(); h.g.step(70); h.run(70); },
  leopardIsland: () => { h.face(7, 5, 0.6); h.g.step(40); },
  dragonFace: () => { h.face(8, 6); h.g.step(60); },
  dragonFar: () => { h.g.teleport(0, null, 0, -0.5); h.g.input({}); h.g.step(60); },
  dragonWake: () => { h.face(8, 3); h.whack(); h.g.step(26); },
  ride: () => { h.mount(8); h.g.step(120); },
  rideTurn: () => { h.mount(8); h.g.step(120); h.g.input({ moveX: 1 }); h.g.step(50); },
  rideClimb: () => { h.mount(8); h.g.step(80); h.g.input({ moveY: -1 }); h.g.step(140); },
  fire: () => { h.mount(8); h.g.step(100); h.g.input({ whack: true }); h.g.step(14); },
  fireLate: () => { h.mount(9); h.g.step(100); h.g.input({ whack: true }); h.g.step(3); h.g.input({}); h.g.step(20); },
  fireMid: () => { h.mount(8); h.g.step(100); h.g.input({ whack: true }); h.g.step(3); h.g.input({}); h.g.step(8); },
  treeWhack: () => { const t = h.g.sim.world.trees.find(t => Math.hypot(t.x, t.z) < 90 && t.scale > 0.9); h.g.teleport(t.x, null, t.z - t.trunkRadius - 1.4, 0.35); h.g.input({}); h.g.step(20); h.whack(); h.g.step(14); },
  // Runs him into a tree: seen from behind as in play, then turned to look at his face.
  bonk: () => h.bonk(8), bonkReel: () => h.bonk(24), bonkDizzy: () => h.bonk(70), bonkEnd: () => h.bonk(155),
  bonkFace: () => { h.bonk(1); h.g.input({ lookX: Math.PI * 0.8 }); h.g.step(1); h.g.input({ lookX: 1e-5 }); h.g.step(50); },
  bonkBlossom: () => { const t = h.g.sim.targets.find(t => t.def.kind === 'tree').def.pos; h.g.teleport(t.x, null, t.z - 5, 0); h.g.input({}); h.g.step(15); h.g.input({ moveY: 1 }); for (let i = 0; i < 90 && !h.g.sim.player.dizzy; i += 1) h.g.step(1); h.g.input({}); h.g.step(60); },
  landing: () => { h.mount(8); h.g.step(40); h.g.input({ jump: true }); h.g.step(3); h.g.input({}); for (let i = 0; i < 60; i += 1) { h.g.step(12); const d = h.g.sim.friends[8]; if (d.mode === 'fly' && h.g.sim.player.mode === 'ground' && d.vel.y < -0.8 && d.speed < 7) break; } },
  waiting: () => { h.mount(8); h.g.step(40); h.g.input({ jump: true }); h.g.step(3); h.g.input({}); for (let i = 0; i < 20 && h.g.sim.friends[8].mode !== 'wait'; i += 1) h.g.step(30); h.g.step(90); },
  remount: () => { h.mount(8); h.g.step(40); h.g.input({ jump: true }); h.g.step(3); h.g.input({}); for (let i = 0; i < 20 && h.g.sim.friends[8].mode !== 'wait'; i += 1) h.g.step(30); h.g.input({ jump: true }); h.g.step(3); h.g.input({}); h.g.step(50); },
  hopOff: () => { h.mount(8); h.g.step(150); h.g.input({ jump: true }); h.g.step(3); h.g.input({}); h.g.step(16); },
};
const names = Object.keys(ALL).filter(n => !only || only.includes(n));
let next = 0;
// Each worker keeps one page: loading takes longer than the pictures.
const worker = async () => {
  if (next >= names.length) return;
  const page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
  let name = '';
  page.on('pageerror', e => console.log(name, 'ERROR', e.message));
  for (let i = 0; i < 40; i += 1) { try { await page.goto(`http://localhost:${port}/?debug`); break; } catch { await page.waitForTimeout(250); } }
  await page.waitForFunction(() => window.__game, null, { timeout: 60000 });
  await page.evaluate(helpers);
  await page.evaluate(() => { window.__game.start(); window.__game.step(1); });
  while (next < names.length) {
    name = names[next++];
    await page.evaluate(`(${ALL[name].toString()})()`);
    const stats = await page.evaluate(() => window.__game.stats());
    await page.waitForTimeout(900);
    if (process.env.HINTS) console.log(name, await page.evaluate(() => { const g = window.__game, p = g.sim.player, d = g.sim.friends[8]; return JSON.stringify({ hint: [...document.querySelectorAll('.bb-hint')].map(n => n.className + getComputedStyle(n).opacity), gap: Math.hypot(d.pos.x - p.pos.x, d.pos.z - p.pos.z), dy: d.pos.y - p.pos.y, mode: d.mode, near: p.nearUnriddenDragon, wait: p.dragonWaiting }); }));
    await page.screenshot({ path: join(out, `${name}.png`) });
    console.log(name, stats.drawCalls, stats.triangles, stats.playerMode, `programs ${stats.programs}`);
    await page.evaluate(() => { window.__game.input({}); });
  }
};
try { await Promise.all([worker(), worker(), worker()]); } finally {
  await browser.close();
  process.kill(-server.pid);
}
