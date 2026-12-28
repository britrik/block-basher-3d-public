#!/usr/bin/env node
// Records real gameplay for the preview card on vibingfun.com: 1280x720, 30 fps, silent, 8 s.
// Usage: node dev/lab-clip.mjs <out.mp4>    Run `npm run build` first. Needs ffmpeg.
// The site allows 2,000,000 bytes: lower RATE if it comes out larger. FRAMES=dir keeps the pictures.
// The game is stepped two ticks a frame, so the footage is smooth however slow this machine draws.
import { chromium } from 'playwright';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'shots/slugger-sloth.mp4');
const dir = mkdtempSync(join(tmpdir(), 'lab-clip-'));
const port = 4400 + Math.floor(Math.random() * 400);
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: 'ignore', detached: true });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

const helpers = () => {
  const g = window.__game;
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  window.h = {
    g,
    face(id, back) {
      const f = g.sim.friends[id];
      const yaw = f.yaw + Math.PI;
      g.teleport(f.pos.x - Math.sin(yaw) * back, f.pos.y + 0.05, f.pos.z - Math.cos(yaw) * back, yaw);
      g.input({});
      g.step(12);
    },
    whack() { g.input({ whack: true }); g.step(3); g.input({}); },
    /** The nearest thing to hit within `reach` that lies roughly ahead. */
    ahead(reach) {
      const p = g.sim.player;
      let best = null, bestScore = Infinity;
      for (const t of g.sim.targets) {
        if (!t.alive || t.def.kind === 'floater') continue;
        const dx = t.def.pos.x - p.pos.x, dz = t.def.pos.z - p.pos.z, d = Math.hypot(dx, dz);
        const turn = wrap(Math.atan2(dx, dz) - p.yaw);
        const score = d * (1 + Math.abs(turn) * 2);
        if (d < reach && Math.abs(turn) < 1.2 && score < bestScore) { bestScore = score; best = { d, turn }; }
      }
      return best;
    },
    chase(i) {
      const t = window.h.ahead(40);
      g.input({ moveY: 1, moveX: t ? Math.max(-1, Math.min(1, -t.turn * 1.6)) : 0.1, whack: Boolean(t && t.d < 3.6 && i % 8 < 3) });
    },
    /** Steers at the nearest toy of these kinds that has not just been played with. */
    toy(kinds, reach, i, climb = 0) {
      const p = g.sim.player;
      let best = null, near = Infinity;
      for (const t of g.sim.toys) {
        if (!kinds.includes(t.kind) || Math.min(t.sinceWhack, t.sinceFire) < 4) continue;
        const dx = t.pos.x - p.pos.x, dz = t.pos.z - p.pos.z, d = Math.hypot(dx, dz);
        const turn = wrap(Math.atan2(dx, dz) - p.yaw);
        if (Math.abs(turn) > 1.9 || d > 60 || d >= near) continue;
        near = d; best = { d, turn, dy: t.pos.y - p.pos.y };
      }
      const clamp = v => Math.max(-1, Math.min(1, v));
      g.input({
        moveX: best ? clamp(-best.turn * 1.8) : 0,
        moveY: climb ? (best ? clamp(-best.dy / Math.max(4, best.d) * climb) : 0) : 1,
        whack: Boolean(best && best.d < reach && i % 10 < 3),
      });
    },
    /** Boards the sky ribbon and rides to this many metres along it. */
    ride(metres) {
      g.teleport(-4.4, 33, 29, 0);
      g.input({ jump: true }); g.step(2); g.input({});
      for (let i = 0; i < 120 && g.sim.player.coasting < 0; i += 1) g.step(1);
      const p = g.sim.player;
      while (p.coasting >= 0 && p.coasting < metres) {
        const left = (metres - p.coasting) / Math.max(5, p.speed) * 60;
        g.step(Math.max(1, Math.min(60, Math.floor(left - 40))));
      }
    },
  };
};
// Each shot: set the scene, then steer it frame by frame. 240 frames in all.
const SHOTS = [
  { // Hanging about, then letting go.
    frames: 40,
    setup: () => { h.g.input({}); h.g.step(100); },
    drive: i => h.g.input({ jump: i === 12 || i === 13, moveY: i > 19 ? 1 : 0 }),
  },
  { // A run through the drums.
    frames: 36,
    setup: () => { h.g.teleport(-5.5, null, 3.5, Math.atan2(-5.5, 4.5)); h.g.input({}); h.g.step(20); for (let i = 0; i < 4; i += 1) { h.toy(['drum'], 0, 9); h.g.step(2); } },
    drive: i => h.toy(['drum'], 3.2, i),
  },
  { // Dragon fire on the popcorn, the puffer and the lanterns.
    frames: 48,
    setup: () => {
      h.face(8, 2.6); h.g.input({ jump: true }); h.g.step(4); h.g.input({}); h.g.step(60);
      const p = h.g.sim.player, t = h.g.sim.toys.find(toy => toy.kind === 'popcorn');
      p.pos.x = t.pos.x; p.pos.y = t.pos.y + 1; p.pos.z = t.pos.z - 26; p.yaw = 0;
      for (let i = 0; i < 12; i += 1) { h.toy(['popcorn'], 0, 9, 1.5); h.g.step(2); }
    },
    drive: i => h.toy(['popcorn', 'lantern', 'puffer'], 15, i, 1.5),
  },
  { // A barrel roll on the leaf, low over the island.
    frames: 32,
    fine: true, // drawn at every tick, for smooth trails off the wingtips
    setup: () => {
      h.g.teleport(-6, 24, -34, 0);
      for (const wait of [8, 24]) { h.g.input({ jump: true }); h.g.step(2); h.g.input({}); h.g.step(wait); }
    },
    drive: i => h.g.input({ moveX: [3, 4, 7, 8].includes(i) ? 1 : 0 }),
  },
  { frames: 34, setup: () => h.ride(136), drive: () => h.g.input({}) },
  { frames: 28, setup: () => h.ride(474), drive: () => h.g.input({}) },
  { frames: 22, setup: () => h.ride(690), drive: () => h.g.input({}) },
];
const shoot = async (shot, start) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', e => console.log('ERROR', e.message));
  for (let i = 0; i < 40; i += 1) { try { await page.goto(`http://localhost:${port}/?debug`); break; } catch { await page.waitForTimeout(250); } }
  await page.waitForFunction(() => window.__game, null, { timeout: 60000 });
  await page.addStyleTag({ content: '.bb-hint{display:none!important}' });
  await page.evaluate(helpers);
  await page.evaluate(() => { window.__game.start(); window.__game.step(1); });
  await page.waitForTimeout(1500); // the title fades by the clock, not by the step
  await page.evaluate(`(${shot.setup.toString()})()`);
  for (let i = 0; i < shot.frames; i += 1) {
    await page.evaluate(`(${shot.drive.toString()})(${i}); window.__game.step(${shot.fine ? 1 : 2}); ${shot.fine ? 'window.__game.step(1);' : ''}`);
    await page.screenshot({ type: 'jpeg', quality: 96, path: join(dir, `${String(start + i).padStart(4, '0')}.jpg`) });
  }
  await page.close();
};
try {
  let start = 0;
  const queue = SHOTS.map(shot => { const at = start; start += shot.frames; return { shot, at }; });
  // Three at a time: each page draws in software and keeps a core busy.
  await Promise.all([0, 1, 2].map(async () => { for (let job = queue.shift(); job; job = queue.shift()) await shoot(job.shot, job.at); }));
  if (process.env.FRAMES) cpSync(dir, resolve(process.env.FRAMES), { recursive: true });
  // Two passes to a set size: this much rushing about would burst the limit at a set quality.
  for (const pass of [1, 2]) {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-framerate', '30', '-i', join(dir, '%04d.jpg'), '-vf', 'format=yuv420p',
      '-c:v', 'libx264', '-preset', 'veryslow', '-b:v', process.env.RATE ?? '1850k', '-pass', String(pass), '-passlogfile', join(dir, 'pass'),
      '-movflags', '+faststart', '-an', ...(pass === 1 ? ['-f', 'null', '/dev/null'] : [out])]);
  }
} finally {
  await browser.close();
  process.kill(-server.pid);
  rmSync(dir, { recursive: true, force: true });
}
