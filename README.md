# Slugger Sloth

Slugger Sloth is a colourful third-person browser game about a sloth with a long stick who runs, jumps, glides and whacks his way around a magical island. Bash puffballs, blossom trees, boulders and crystals to build a chain, ride the wind between floating islands, and light all five gongs to set off the fireworks. There is no score, timer or way to lose.

Play it at <https://sloth.vibingfun.com/>, and read how it was made at <https://sloth.vibingfun.com/making-of/>.

## Run, build and test

```sh
npm install
npm run dev
npm run check
npm test
npm run build
npm run build:standalone
npm run e2e
```

`npm run e2e` needs `dist/`, so run `npm run build` first, and a browser, which `npx playwright install chromium` fetches once. `npm run build:standalone` creates `dist-standalone/index.html`, which can be opened directly with `file://`.

## Controls

| Device | Move and steer | Jump and glide | Whack | Look | Pause |
| --- | --- | --- | --- | --- | --- |
| Keyboard and mouse | WASD or arrow keys | Space (twice to glide) | E, F, J, Enter or left click | Right-button drag | Esc or P |
| Controller | Left stick | A (twice to glide) | X or right trigger | Right stick | Start |
| Touch | Floating stick on the left | Cream arrow button (tap twice to glide) | Big coral stick button | Drag on the right | Corner button |

## The animals

- **Capybaras** (five): bop one and it joins your parade, trotting beside you. Land on one to bounce. They sit and wait while you fly.
- **Snow leopards** (three): bop one and it runs with you for a while, pouncing on things to bash.
- **Dragons** (two): stand beside one and jump to climb on. Steer as when gliding, whack to breathe fire, jump to hop off. Stand still afterwards and the dragon lands beside you to be ridden again.

Nothing hurts them; a bop is a game to them. The stick also knocks on every tree, giant mushroom and rock, whether or not it scores.

## Hanging and climbing

He starts the game hanging upside down from a branch: jump to let go. After that:

- **Climb:** jump into a tree to grab the trunk, then forward and back to go up and down, left and right to go round it.
- **Hang:** climb up to the branch and he swings underneath it. Left and right shimmy along; forward and back swing him.
- **Let go:** jump. With a direction held he is flung that way, further the more he was swinging.

Run him into a tree and he bounces off, staggers about and sees ducks for a moment. Swing on the way in and the stick fends it off.

## Aerobatics

While gliding or riding a dragon, tap a direction twice:

- **Left or right:** a barrel roll.
- **Back:** a loop the loop.
- **Forward:** a corkscrew plunge.

The golden ribbon in the sky is a rollercoaster. The wind over the meadow lifts him to its gate; fly through the hoops to ride it: a drop from 92 metres, a vertical loop, hills, a corkscrew and a spiral home, in about 34 seconds. Jump to leave it. The Calm setting keeps the horizon level throughout.

## The toys

Eight kinds, each with its own noise and its own answer to a whack: drums, bellflowers, jellies, melons, lanterns, flying popcorn cobs, grumpy clouds and puffers. The four that fly also answer a dragon's fire. Play all five drums within six seconds, or light all eight lanterns, for a surprise.

## Structure

- `src/sim` contains the deterministic world, movement and combat simulation.
- `src/input` turns keyboard, touch, controller and tilt input into simulation frames.
- `src/camera`, `src/render`, `src/audio` and `src/haptics` present the simulation.
- `src/ui` contains the title, HUD, pause screen, settings and touch controls.
- `src/game.ts` owns the fixed-step loop and joins these systems together.

## Tuning the feel

- How the animals behave is in `src/sim/friends.ts`; dragon flight and fire are in `src/sim/ride.ts`; solid scenery is in `src/sim/solids.ts`.
- The music (four recorded MP3s) is in `src/audio/media`; how it is mixed is in `src/audio/music.ts`.
- Movement, jumping, gliding, rescue and collision numbers are in `src/sim/player.ts`.
- Swing timing, reach, chain decay, gong and festival timings are in `src/sim/combat.ts`.
- Hanging and climbing are in `src/sim/climb.ts`, aerobatics in `src/sim/tricks.ts`, the ribbon's shape and speed in `src/sim/coaster.ts`, and the toys in `src/sim/toys.ts`.
- Terrain, target placement, updrafts and bounce pads are in `src/sim/world.ts`.
- Camera distance, field of view, banking and shake are in `src/camera/chase.ts`.
- Touch dead zones and controller mapping are in `src/input`; comfort presets are in `src/core/settings.ts`.

## Licence: MIT

See [LICENSE](LICENSE). Copyright (c) 2026 Richard Hewitt (britrik).
