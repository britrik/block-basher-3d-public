#!/usr/bin/env node
// Films strips of his moves and saves contact sheets to dev-shots/ride-<move>.png, at twice the
// pixel size. Run `npm run build` first.
// Usage: node dev/ride-shot.mjs [--only hang,climb] [--phone] [--close] [--cols 4] [--thrill 1]
// Pictures go to dev-shots/ride-<move>[-phone][-close][-thrill<t>].png.
import { chromium } from 'playwright';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const only = option('--only')?.split(',');
const phone = args.includes('--phone');
const close = args.includes('--close');
const cols = Number(option('--cols') ?? 4);
const small = args.includes('--small');
const thrill = Number(option('--thrill') ?? 1);
const out = resolve('dev-shots');
mkdirSync(out, { recursive: true });
// The pictures are for looking at, not for keeping.
if (!existsSync(join(out, '.gitignore'))) writeFileSync(join(out, '.gitignore'), '*\n');

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer((request, response) => {
  let file = join(resolve('dist'), new URL(request.url, 'http://x').pathname.replaceAll('..', ''));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) return void response.writeHead(404).end();
  response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const viewport = phone ? { width: 360, height: 640 } : { width: 640, height: 360 };

// ---------------------------------------------------------------------------------------------
// Moves. Each sets the scene in the page and returns, then `frames` says how many steps to run
// before each picture. `look` is a close-up from beside him, relative to his position.

/** Starts play from the hang, settles, and turns the hints off so they do not cover him. */
async function fresh(page, start = true) {
  await page.evaluate(go => {
    const g = window.__game;
    if (go) g.start();
    g.input({});
  }, start);
}

function nearestTree(g, minHeight = 3) {
  const p = g.sim.player.pos;
  return g.sim.world.trees.filter(t => t.trunkHeight > minHeight && t !== g.sim.world.trees[g.sim.world.homeTree])
    .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
}

const glideAt = `(x, y, z, yaw) => {
  const g = window.__game;
  g.teleport(x, y, z, yaw);
  g.input({ jump: true }); g.step(2); g.input({}); g.step(8);
  g.input({ jump: true }); g.step(2); g.input({}); g.step(30);
}`;

const MOVES = {
  title: {
    reload: true,
    setup: async page => { await page.evaluate(() => window.__game.input({})); },
    frames: [1, 40, 40, 40],
    look: { from: { x: 0.2, y: 0.9, z: -2.2 }, at: { x: 0, y: 0.85, z: 0 }, fov: 40 },
  },
  hang: {
    reload: true,
    setup: async page => { await fresh(page); },
    frames: [1, 20, 30, 30, 30, 30, 30, 30],
    look: { from: { x: 0.3, y: 0.7, z: -2.3 }, at: { x: 0, y: 0.85, z: 0 }, fov: 40 },
  },
  shimmy: {
    reload: true,
    setup: async page => { await fresh(page); await page.evaluate(() => { const g = window.__game; g.step(60); g.input({ moveX: 1 }); }); },
    frames: [6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6],
    look: { from: { x: 0.0, y: 0.7, z: -2.6 }, at: { x: 0, y: 0.85, z: 0 }, fov: 40 },
  },
  swing: {
    reload: true,
    setup: async page => { await fresh(page); await page.evaluate(() => { const g = window.__game; g.step(30); g.input({ moveY: 1 }); g.step(30); g.input({ moveY: -1 }); g.step(30); g.input({ moveY: 1 }); g.step(30); g.input({}); }); },
    frames: [1, 8, 8, 8, 8, 8, 8, 8],
    look: { from: { x: 2.6, y: 0.8, z: 0 }, at: { x: 0, y: 0.85, z: 0 }, fov: 45 },
  },
  drop: {
    reload: true,
    setup: async page => { await fresh(page); await page.evaluate(() => { const g = window.__game; g.step(60); g.input({ jump: true }); g.step(1); g.input({}); }); },
    frames: [1, 3, 3, 3, 3, 3, 3, 4, 4, 6, 10, 20],
  },
  fling: {
    reload: true,
    setup: async page => { await fresh(page); await page.evaluate(() => { const g = window.__game; g.step(30); g.input({ moveY: 1 }); g.step(50); g.input({ moveY: 1, jump: true }); g.step(1); g.input({ moveY: 1 }); }); },
    frames: [1, 4, 4, 4, 4, 4, 6, 6, 8, 10, 14, 20],
  },
  climb: {
    setup: async page => {
      await fresh(page);
      await page.evaluate(() => {
        const g = window.__game;
        const p = g.sim.player.pos;
        const t = g.sim.world.trees.filter(tree => tree.trunkHeight > 4.5 && tree.shape === 0).sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
        const yaw = Math.atan2(t.branch.dirX, t.branch.dirZ) + 2.2;
        g.teleport(t.x - Math.sin(yaw) * 4, null, t.z - Math.cos(yaw) * 4, yaw);
        g.step(30); g.input({ moveY: 1 }); g.step(12); g.input({ moveY: 1, jump: true }); g.step(2); g.input({ moveY: 1 });
        for (let i = 0; i < 90 && g.sim.player.mode !== 'climb'; i += 1) g.step(1);
      });
    },
    frames: [1, 8, 8, 8, 8, 8, 8, 8, 12, 12, 12, 12],
    look: { from: { x: 2.2, y: 1.2, z: 2.2 }, at: { x: 0, y: 0.8, z: 0 }, fov: 45, local: true },
  },
  cheeky: {
    setup: async page => {
      await fresh(page);
      await page.evaluate(() => {
        const g = window.__game;
        const t = g.sim.world.trees.filter(tree => tree.trunkHeight > 4.5).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
        g.teleport(t.x - 3, null, t.z, Math.PI / 2);
        g.step(20); g.input({ moveY: 1 }); g.step(8); g.input({ moveY: 1, jump: true }); g.step(2); g.input({ moveY: 1 });
        for (let i = 0; i < 90 && g.sim.player.mode !== 'climb'; i += 1) g.step(1);
        g.step(30); g.input({});
      });
    },
    frames: [1, 30, 30, 30, 30, 30, 30, 30],
  },
  round: {
    setup: async page => {
      await fresh(page);
      await page.evaluate(() => {
        const g = window.__game;
        const t = g.sim.world.trees.filter(tree => tree.trunkHeight > 4.5).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
        g.teleport(t.x - 3, null, t.z, Math.PI / 2);
        g.step(20); g.input({ moveY: 1 }); g.step(8); g.input({ moveY: 1, jump: true }); g.step(2); g.input({ moveY: 1 });
        for (let i = 0; i < 90 && g.sim.player.mode !== 'climb'; i += 1) g.step(1);
        g.step(20); g.input({ moveX: 1 });
      });
    },
    frames: [1, 10, 10, 10, 10, 10, 10, 10],
  },
  top: {
    setup: async page => {
      await fresh(page);
      await page.evaluate(() => {
        const g = window.__game;
        const t = g.sim.world.trees.filter(tree => tree.trunkHeight > 4.5).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
        g.teleport(t.x - 3, null, t.z, Math.PI / 2);
        g.step(20); g.input({ moveY: 1 }); g.step(8); g.input({ moveY: 1, jump: true }); g.step(2); g.input({ moveY: 1 });
        for (let i = 0; i < 300 && !(g.sim.player.mode === 'climb' && g.sim.player.pos.y > t.branch.y - 0.6); i += 1) g.step(1);
      });
    },
    frames: [1, 6, 6, 6, 6, 6, 10, 15],
  },
  somersault: {
    setup: async page => {
      await fresh(page);
      await page.evaluate(() => {
        const g = window.__game;
        const t = g.sim.world.trees.filter(tree => tree.trunkHeight > 4.5).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
        g.teleport(t.x - 3, null, t.z, Math.PI / 2);
        g.step(20); g.input({ moveY: 1 }); g.step(8); g.input({ moveY: 1, jump: true }); g.step(2); g.input({ moveY: 1 });
        for (let i = 0; i < 90 && g.sim.player.mode !== 'climb'; i += 1) g.step(1);
        g.step(40); g.input({}); g.step(30); g.input({ jump: true }); g.step(1); g.input({});
      });
    },
    frames: [1, 3, 3, 3, 3, 3, 3, 3, 3, 4, 6, 12],
  },
  roll: {
    reload: true,
    setup: async page => {
      await fresh(page);
      await page.evaluate(glide => { const g = window.__game; eval(glide)(10, 40, -60, 0); g.input({ moveX: 1 }); g.step(3); g.input({}); g.step(3); g.input({ moveX: 1 }); g.step(3); g.input({}); }, glideAt);
    },
    frames: [1, 4, 4, 4, 4, 4, 4, 4, 4, 4, 6, 10],
  },
  loop: {
    reload: true,
    setup: async page => {
      await fresh(page);
      await page.evaluate(glide => { const g = window.__game; eval(glide)(10, 40, -60, 0); g.input({ moveY: -1 }); g.step(3); g.input({}); g.step(3); g.input({ moveY: -1 }); g.step(3); g.input({}); }, glideAt);
    },
    frames: [1, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 10],
  },
  plunge: {
    reload: true,
    setup: async page => {
      await fresh(page);
      await page.evaluate(glide => { const g = window.__game; eval(glide)(10, 60, -60, 0); g.input({ moveY: 1 }); g.step(3); g.input({}); g.step(3); g.input({ moveY: 1 }); g.step(3); g.input({}); }, glideAt);
    },
    frames: [1, 5, 5, 5, 5, 5, 5, 5, 6, 8, 10, 12],
  },
  coaster: {
    setup: async page => {
      await fresh(page);
      await page.evaluate(() => {
        const g = window.__game;
        g.teleport(-4.4, 33, 29, 0);
        g.input({ jump: true }); g.step(2); g.input({});
        for (let i = 0; i < 120 && g.sim.player.coasting < 0; i += 1) g.step(1);
      });
    },
    // From in front and to one side, turned with his heading, to see his face and arms.
    look: { from: { x: 1.4, y: 0.9, z: 3.2 }, at: { x: 0, y: 0.6, z: 0 }, fov: 45, local: true },
    // Board, lift, crest, the drop, the skim, the loop, the hills, the corkscrew, the helix, home.
    marks: [2, 60, 126, 140, 160, 301, 461, 495, 601, 700, 781, 860],
  },
};

// ---------------------------------------------------------------------------------------------

async function sheet(page, name, shots, labels) {
  const url = await page.evaluate(async ([images, columns, texts]) => {
    const bitmaps = await Promise.all(images.map(src => fetch(`data:image/png;base64,${src}`).then(r => r.blob()).then(b => createImageBitmap(b))));
    const w = bitmaps[0].width;
    const h = bitmaps[0].height;
    const rows = Math.ceil(bitmaps.length / columns);
    const canvas = document.createElement('canvas');
    canvas.width = w * Math.min(columns, bitmaps.length);
    canvas.height = h * rows;
    const c = canvas.getContext('2d');
    c.fillStyle = '#222';
    c.fillRect(0, 0, canvas.width, canvas.height);
    bitmaps.forEach((b, i) => {
      const x = (i % columns) * w;
      const y = Math.floor(i / columns) * h;
      c.drawImage(b, x, y);
      c.fillStyle = 'rgba(0,0,0,.55)';
      c.fillRect(x, y, 150, 26);
      c.fillStyle = '#fff';
      c.font = '18px sans-serif';
      c.fillText(texts[i], x + 6, y + 19);
    });
    return canvas.toDataURL('image/png');
  }, [shots.map(s => s.toString('base64')), cols, labels]);
  const file = join(out, `ride-${name}${phone ? '-phone' : ''}${close ? '-close' : ''}${thrill < 1 ? `-thrill${thrill}` : ''}.png`);
  writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
  console.log(file);
}

try {
  const context = await browser.newContext({ viewport, deviceScaleFactor: small ? 1 : 2, hasTouch: phone, isMobile: phone });
  await context.addInitScript(level => {
    localStorage.setItem('sloth-basher-hints', JSON.stringify(['whack', 'jump', 'glide', 'dive', 'swoop', 'ride', 'fire', 'hang', 'climb', 'roll', 'coaster']));
    localStorage.setItem('sloth-basher-settings', JSON.stringify({ thrill: level, shake: 0, hitStop: true, sound: 0, music: 0, buzz: false, tilt: false, preset: 'custom' }));
  }, thrill);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const port = server.address().port;
  const load = async () => {
    await page.goto(`http://127.0.0.1:${port}/?debug`);
    await page.waitForFunction(() => window.__game, null, { timeout: 60_000 });
  };
  await load();
  await fresh(page, false);
  for (const [name, move] of Object.entries(MOVES)) {
    if (only && !only.includes(name)) continue;
    if (move.reload) await load();
    await move.setup(page);
    const shots = [];
    const labels = [];
    const film = async () => {
      if (close && move.look) {
        await page.evaluate(look => {
          const g = window.__game;
          let { from, at } = look;
          if (look.local) {
            const yaw = g.sim.player.yaw;
            const c = Math.cos(yaw), s = Math.sin(yaw);
            const turn = v => ({ x: v.x * c + v.z * s, y: v.y, z: -v.x * s + v.z * c });
            from = turn(from);
            at = turn(at);
          }
          g.film({ from, at, fov: look.fov, relative: true });
          g.step(1);
        }, move.look);
      } else {
        await page.evaluate(() => { window.__game.film(null); window.__game.step(1); });
      }
      shots.push(await page.screenshot());
      labels.push(await page.evaluate(() => { const p = window.__game.sim.player; return `${p.mode}${p.coasting >= 0 ? ' ' + Math.round(p.coasting) : ''} ${Math.round(p.speed)}`; }));
    };
    if (move.marks) {
      for (const mark of move.marks) {
        await page.evaluate(s => {
          const g = window.__game;
          const p = g.sim.player;
          // In chunks to half a second short of the mark, then step by step, so the wind trails are
          // drawn as smoothly as they are in play: every step() also draws once, and
          // drawing is slow in software.
          for (let i = 0; i < 3000 && p.coasting >= 0 && p.coasting < s; i += 1) {
            const ahead = ((s - p.coasting) / Math.max(5, p.speed)) * 60;
            g.step(Math.max(1, Math.min(60, Math.floor(ahead - 30))));
          }
        }, mark);
        await film();
      }
    } else {
      for (const n of move.frames) {
        if (n > 1) await page.evaluate(k => { for (let i = 1; i < k; i += 1) window.__game.step(1); }, n);
        await film();
      }
    }
    await sheet(page, name, shots, labels);
  }
  if (errors.length) console.error(errors.join('\n'));
} finally {
  await browser.close();
  server.close();
}
