# Block Basher 3D: design

Status: v2, after two independent red teams (engineering; player experience). Rulings are at the end.

## Intent
A third-person 3D browser game in which a cute sloth with a long stick runs, leaps, glides and whacks
things through a lush world. It exists for one young player who loved bashing things in Minecraft and
wants a game that makes it *feel like you are moving*. Success is that he grins, leans in his chair and
wants another go. The 2D predecessor drifted into "a ship in space" because this was never written down.

## Pillars, in priority order
1. **Whacking feels fantastic.** Every hit has anticipation, contact, reaction and reward.
2. **You feel speed in your stomach.** Swoops, drops, banking turns.
3. **It is beautiful and smooth.** Rounded, lush and colourful. Never voxel or low-res blocky.
4. **The player owns the intensity.** Exciting and overwhelming sit close together.
5. **Nothing punishes.** No death, timers, lost progress or required reading.

## Non-goals (this version)
Multiplayer, accounts, server, endless world, levels, enemies, shop, native app, licensed or downloaded art.
Anti-goals: a ship; Minecraft look-alike; nagging text; anything that locks him out of playing.

## Platforms
PC (keyboard/mouse, controller), iPhone 16 and 18 (Safari), Xiaomi Pad 7 (Chromium browser). Static files only.
Target 60 fps, never knowingly below 30. Real devices cannot be tested here and must be reported as untested.

## World
One hand-shaped island about 320 m across, deterministic from a fixed seed. Y is up. Spawn is a sunny meadow at the
origin facing +Z, inside a ring of 8 puffballs 5 m away, with the first gong straight ahead and an updraft beyond it.
Jungle to one side, crystal gully to the other, giant-mushroom grove behind, a 48 m ridge ahead to leap from, and four
floating islands above. Every floating island has a visible updraft rooted on ground you can walk to.
A sea of cloud surrounds it. Falling in is the best ride in the game: a huge springy arc back to the meadow.

**Colour rule: whackable things are warm (coral, amber, magenta) and bob gently. Scenery is cool green, teal and blue.**

## Movement
- Run: 0 to full in 0.35 s. 11 m/s, up to 16 with a full chain. Stops in about 0.25 s.
- Jump: about 4 m, cut short on early release. Coyote time and input buffer 0.1 s each.
- Glide: press jump again in the air. **Push forward to dive; let go and you swoop back up.** That is the whole lesson.
  Sideways banks. Pulling back climbs until speed runs out, then the nose drops by itself. 10 to 45 m/s. It self-levels
  and never stalls badly. Pressing jump again closes the cape.
- **Whacking keeps you flying.** Each airborne hit gives speed and lift. Trails of floating puffballs lead from the ridge
  and the updrafts to the islands, so the best way to fly is to bash your way along. Hitting one curves the glide towards
  the next: holding whack alone flies a whole trail. Steering away or pulling back always wins over the help.
- **Slam:** hitting the ground at 22 m/s or more downward (more than an ordinary jump) sends out a shockwave that breaks everything within 4 to 10 m.
  No button. The faster the dive, the bigger the slam.
- Mushroom caps launch him high when landed on. Landing keeps up to 24 m/s and eases to a run over 1.5 s. No fall damage.
- Slopes over 50 degrees slide. Movement is swept in steps of at most 0.25 m so nothing is tunnelled through.

## Whacking
- One button; the very first press works. Swing 0.34 s: 0.06 cock, contact window 0.06 to 0.22, recover. Holding repeats
  every 0.45 s. Every swing whooshes, even a miss.
- Reach 3.4 m, arc 150 degrees, generous height. A target within 6 m and 60 degrees ahead pulls the sloth up to 1.5 m
  towards it, never over a drop. With nothing in front, he spins to hit whatever is within reach behind him.
- Contact, at most once per swing: hit-stop 45 ms, 70 when something breaks, 90 for a slam or gong; while holding, repeat
  hits within 1 s use 20 ms. Target squashes in 40 ms and springs back. Every hit has 120 ms or more of visible reaction,
  so it still lands with the sound off.
- Hits to break: puffball 1, floater 1, crystal 1, tree 2, boulder 3. Gongs never break. Targets never block movement.
- Chain: hits within 5 s, capped at 10 for effects. Raises run speed, debris (8 to 24 pieces), stick glow and music layers.
  It drains slowly, never shows a failure and never makes a losing sound.
- Regrowth in the same spot after 12 s, waiting until the player is 6 m away.
- Five gongs, tuned to a pentatonic scale. Unlit ones hum quietly every 5 s so they can be found by ear. Lighting all five
  starts a 25 s festival: fireworks (particles only), full music, maximum debris. Then they quietly reset.

## Camera and thrill
Behind the sloth: 5.4 m back, 2.2 m up, easing out to 9 m at speed. Vertical field of view 60 degrees plus up to 32 x Thrill
with speed. Roll up to 28 degrees x Thrill in glides. Springy lag, stomach-dip when leaving a ledge, punch-in on slams.
Shake is mostly rotation, at most 3 degrees, never stacks past the cap, and grows with the chain.
Swept against the terrain and islands: pulls in instantly, eases out over 0.25 s, never closer than 1.2 m.
Springs reset after any teleport. Manual look (mouse, right stick, right-side drag) recentres after 1 s.

## Comfort settings (icons first, saved on the device)
Three big picture buttons: a sleepy, a smiling and a wild-eyed sloth.
| Preset | Thrill | Shake | Hit-stop |
|---|---|---|---|
| Calm | 0 | 0 | off |
| Fun (default) | 0.6 | 0.7 | on |
| Bonkers | 1 | 1 | on |
Below them, sliders for Thrill, Shake, Sound (0.7) and Music (0.5). Buzz appears only where supported, Tilt only on touch.
prefers-reduced-motion starts in Calm unless the player has chosen otherwise. No full-screen flashes at all, ever.
Pausing: a 48 px icon in the top corner, Esc, P, Start, losing focus, or hiding the page. All inputs clear. A big play button resumes.

## Controls
| | Move/steer | Jump/glide | Whack | Look | Pause |
|---|---|---|---|---|---|
| Keyboard/mouse | WASD, arrows | Space | J, Enter, left click | drag right button | Esc, P |
| Controller | left stick | A | X or right trigger | right stick | Start |
| Touch | floating stick, left 45% | 76 px button | 112 px button, lower right | drag, right side | icon |
Pointer Events with one owner per control; released on up, cancel, lost capture, blur, page hide. Safe-area insets of at
least 16 px. Portrait and landscape. The last device used wins; stick dead zone 0.18.
Tilt is off by default: 300 ms calibration, 3 degree dead zone, 18 degree full lock, 100 ms smoothing, remapped for screen
rotation. Refused or silent sensors fall back to the stick.

## Impact and haptics
Haptics use navigator.vibrate on Android and gamepad rumble. iPhone Safari has neither, so shake, sound and
hit-stop carry it. A thin `Haptics` interface leaves room for a native wrapper later.

## Look
**A honeyed jungle at magic hour.** Sky #2A6FDB overhead to #FFD9A0 at the horizon; sun #FFE3B0; shadows blue-violet
#3B4A8C, never black; grass #7ED348 to #2FA866; trunks #8A5A3B. Whackables: puffballs #FF7A4D and #FFC145, crystals #FF5FA8 with
#57E6FF glints, boulders warm amber with glowing cracks, whackable trees with coral blossom crowns. Soft shaded, rim-lit,
hazy with distance, everything swaying. Rounded, chunky silhouettes with bevels. If a screenshot could pass for a default
Three.js demo, it is not finished.

Sloth, about 1.5 m: big round head, a third of his height; cream face, dark swept eye patches, big glossy eyes with two
highlights, a wide sleepy-happy smile; shaggy brown fur with a mossy green tuft; very long arms, three soft claws; a huge
leaf cape that snaps open as a glider; a knobbly stick longer than he is, whose swoosh glows brighter with the chain.
He is slow and dozy standing still, and gleefully unhinged at speed. All geometry and textures are made in code.

## Sound
All synthesised with Web Audio: a layered thump per material (low body, mid knock, bright debris), wind that rises with speed,
a stretching creak and snap for the cape, tuned gongs, and a light pentatonic percussion groove whose layers follow the chain.
Hits quantise nothing; they sound instantly. Compressor on the master, at most 24 voices. The context is created or resumed
inside every trusted press while suspended. Nothing in the game depends on hearing.

## Technology and approaches
- **Three.js + TypeScript + Vite (chosen).** One link on every device, all code, easy to iterate.
- Godot web: Compatibility renderer only, known Safari trouble. Unity web: heavy, editor-centred workflow.
WebGLRenderer, no physics engine: a custom controller over an analytic height function plus platform discs.
Simulation is pure TypeScript with no Three.js or DOM so it can be tested; rendering reads its state.
Fixed 60 Hz simulation step with interpolation.

## Performance
At most 150 draw calls, 350k triangles (low tier 90 and 180k). Drawing buffer capped at 2.0 million pixels, pixel ratio 2,
1.5 on touch. If p95 of the last 120 frames exceeds 18 ms for 2 s, resolution drops by 0.1; it climbs back 0.05 after 10 s under
13 ms. No per-frame allocation in hot paths. WebGL context loss pauses, then recovers on restore with a tap to resume.
Release check on real devices: 20 minutes each, rotate, background, silent mode, denied tilt.

## Hosting
Static `dist/`, for Cloudflare Pages on a vibingfun.com subdomain. Deployment is the owner's step.

## Red-team rulings
- **Rejected: capping flight at 18 m/s and removing chain speed.** It would be safer and would lose the point of the game.
  The concern behind it was right, so flight was made learnable (dive, let go, swoop) and tied to whacking.
- **Rejected: landscape only, separate look removed.** Phones get held both ways; the camera already follows by itself.
- **Accepted:** puffball ring at spawn, whoosh on a miss, hit-stop limits, rotation-only shake, regrow in place, humming gongs,
  updraft to every island, larger touch targets, no flashes, no accidental pause, presets instead of a wall of settings.
- **Accepted:** swept movement, explicit island volumes, frozen accumulator in hit-stop, context-loss recovery, fill-rate caps,
  camera sweep, tilt calibration, input ownership.
- **Cut:** flaps, crystal gully speed boost, separate flash setting.
