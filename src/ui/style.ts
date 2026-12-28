/**
 * The interface look: chunky painted-wood toys. Cream shapes outlined in dark brown, sitting on a
 * darker lip that sinks when pressed. Injected once as a style element so nothing is downloaded.
 */
const CSS = `
:root {
  --bb-ink: #4B3426;
  --bb-cream: #FFF4DC;
  --bb-cream-lip: #D7B985;
  --bb-coral: #FF7A4D;
  --bb-coral-lip: #C24E28;
  --bb-leaf: #6CC24A;
  --bb-leaf-lip: #3F9A3E;
  --bb-gold: #FFC145;
  --bb-safe-t: max(16px, env(safe-area-inset-top));
  --bb-safe-r: max(16px, env(safe-area-inset-right));
  --bb-safe-b: max(16px, env(safe-area-inset-bottom));
  --bb-safe-l: max(16px, env(safe-area-inset-left));
}
.bb-ui, .bb-touch {
  font-family: ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", Quicksand, Nunito, system-ui, sans-serif;
  color: var(--bb-ink);
  -webkit-user-select: none;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
}
.bb-svg { display: block; width: 100%; height: 100%; overflow: visible; }
.bb-ui [hidden] { display: none !important; }

/* Layers fade in and out; hidden ones are inert and take no pointers. */
.bb-layer {
  position: absolute; inset: 0; box-sizing: border-box;
  opacity: 0; visibility: hidden; pointer-events: none;
  transition: opacity .45s ease, visibility 0s linear .45s;
}
.bb-layer.is-shown { opacity: 1; visibility: visible; transition: opacity .45s ease, visibility 0s; }

/* ---- Buttons ---------------------------------------------------------------------------- */
.bb-btn {
  --lip: var(--bb-cream-lip); --lift: 6px;
  position: relative; box-sizing: border-box; display: grid; place-items: center;
  margin: 0; padding: 0; appearance: none; -webkit-appearance: none;
  font: inherit; color: inherit; cursor: pointer; pointer-events: auto; outline: none;
  touch-action: none; -webkit-tap-highlight-color: transparent;
  background: var(--bb-cream);
  border: 3px solid var(--bb-ink);
  box-shadow: 0 var(--lift) 0 var(--lip), 0 calc(var(--lift) + 5px) 14px rgba(52, 32, 20, .28),
    inset 0 3px 0 rgba(255, 255, 255, .55), inset 0 -4px 0 rgba(75, 52, 38, .1);
  transform: translateY(0);
  transition: transform 90ms ease-out, box-shadow 90ms ease-out, background-color .2s;
}
.bb-btn:active, .bb-btn.is-down {
  transform: translateY(calc(var(--lift) - 1px));
  box-shadow: 0 1px 0 var(--lip), 0 3px 6px rgba(52, 32, 20, .25),
    inset 0 3px 0 rgba(255, 255, 255, .4), inset 0 -2px 0 rgba(75, 52, 38, .1);
  transition-duration: 25ms;
}
.bb-round { width: 48px; height: 48px; border-radius: 50%; }
.bb-round .bb-svg { width: 30px; height: 30px; }

/* Focus ring: brown with cream either side, readable over sky, grass or the cream board. */
.bb-focusable::after {
  content: ""; position: absolute; inset: -10px; border-radius: inherit; pointer-events: none;
  border: 4px solid var(--bb-ink);
  box-shadow: 0 0 0 3px var(--bb-cream), inset 0 0 0 3px var(--bb-cream);
  opacity: 0; transform: scale(.9);
  transition: opacity .15s ease, transform .2s cubic-bezier(.3, 1.6, .5, 1);
}
.bb-focusable:focus-visible::after, .bb-ui[data-nav="key"] .bb-focusable:focus::after { opacity: 1; transform: scale(1); }

.bb-play {
  --lip: var(--bb-coral-lip); --lift: 9px;
  border-radius: 50%; border-width: 4px; background: var(--bb-coral);
}
.bb-play .bb-svg { width: 58%; height: 58%; margin-left: 7%; filter: drop-shadow(0 2px 0 rgba(120, 40, 14, .35)); }
.bb-play.is-waiting { filter: saturate(.35) brightness(1.05); animation: bb-breathe 2.6s ease-in-out infinite; }

/* ---- Title ------------------------------------------------------------------------------ */
.bb-title {
  pointer-events: auto; cursor: pointer; touch-action: none;
  background:
    radial-gradient(120% 70% at 50% 0%, rgba(42, 111, 219, .28), rgba(42, 111, 219, 0) 60%),
    linear-gradient(rgba(75, 52, 38, 0) 55%, rgba(75, 52, 38, .22));
}
.bb-title-centre {
  position: absolute; inset: 0; box-sizing: border-box;
  display: flex; flex-direction: column; align-items: center; justify-content: space-between;
  padding: calc(var(--bb-safe-t) + clamp(6px, 4vh, 48px)) var(--bb-safe-r) calc(var(--bb-safe-b) + clamp(4px, 2.5vh, 28px)) var(--bb-safe-l);
}
.bb-gear { position: absolute; top: var(--bb-safe-t); right: var(--bb-safe-r); width: 44px; height: 44px; --lift: 4px; }
.bb-gear .bb-svg { width: 28px; height: 28px; }
.bb-logo {
  position: relative; margin: 0; max-width: 100%; isolation: isolate;
  display: flex; flex-direction: column; flex-wrap: nowrap; justify-content: center; align-items: center; column-gap: .26em; row-gap: .04em;
  font-size: clamp(46px, min(12.5vw, 17vh), 132px); font-weight: 900; line-height: .94; letter-spacing: .005em;
}
.bb-word { display: inline-flex; white-space: nowrap; }
.bb-letter {
  --fill: var(--bb-cream);
  position: relative; display: inline-block; color: var(--fill);
  -webkit-text-stroke: .12em var(--bb-ink); paint-order: stroke fill;
  text-shadow: 0 .085em 0 var(--bb-ink), 0 .15em .1em rgba(40, 22, 12, .35);
  transform-origin: 50% 92%;
  animation: bb-wobble 3.4s ease-in-out infinite;
  animation-delay: calc(var(--i) * -.29s);
}
.bb-tone-0 { --fill: #FF7A4D; }
.bb-tone-1 { --fill: #FFC145; }
.bb-tone-2 { --fill: #FFF4DC; }
.bb-letter.is-bonk { animation: bb-wobble 3.4s ease-in-out infinite, bb-bonk .65s cubic-bezier(.25, 1.5, .5, 1); animation-delay: calc(var(--i) * -.29s), 0s; }
@keyframes bb-wobble { 0%, 100% { rotate: -3.5deg; translate: 0 0; } 50% { rotate: 3.5deg; translate: 0 -.035em; } }
@keyframes bb-bonk {
  0% { scale: 1 1; } 14% { scale: 1.22 .66; } 40% { scale: .9 1.14; } 65% { scale: 1.05 .96; } 100% { scale: 1 1; }
}
.bb-logo-stick {
  --side: 1;
  position: absolute; z-index: -1; left: var(--x, 50%); top: calc(var(--y, 0px) + .2em - 1.8em);
  width: .42em; height: 1.8em; margin-left: -.21em;
  transform-origin: 50% 0; opacity: 0; pointer-events: none;
  rotate: calc(var(--side) * -60deg);
  filter: drop-shadow(0 .04em .04em rgba(40, 22, 12, .35));
}
.bb-logo-stick.is-swing { animation: bb-swing 1.05s ease-in-out; }
@keyframes bb-swing {
  0% { opacity: 0; rotate: calc(var(--side) * -60deg); }
  14% { opacity: 1; }
  28.5% { rotate: 0deg; animation-timing-function: ease-out; }
  42% { rotate: calc(var(--side) * -14deg); }
  62% { opacity: 1; rotate: calc(var(--side) * -8deg); }
  100% { opacity: 0; rotate: calc(var(--side) * -55deg); }
}
.bb-logo-star { position: absolute; left: var(--x, 50%); top: calc(var(--y, 0px) + .2em); width: 0; height: 0; pointer-events: none; }
.bb-logo-star .bb-svg { position: absolute; width: .26em; height: .26em; left: -.13em; top: -.13em; opacity: 0; }
.bb-logo-star.is-pop .bb-svg:nth-child(1) { animation: bb-spark-a .6s ease-out; }
.bb-logo-star.is-pop .bb-svg:nth-child(2) { animation: bb-spark-b .6s ease-out; }
.bb-logo-star.is-pop .bb-svg:nth-child(3) { animation: bb-spark-c .6s ease-out; }
@keyframes bb-spark-a { 0% { opacity: 1; transform: scale(.3); } 100% { opacity: 0; transform: translate(-.5em, -.3em) rotate(-50deg) scale(1); } }
@keyframes bb-spark-b { 0% { opacity: 1; transform: scale(.3); } 100% { opacity: 0; transform: translate(.05em, -.55em) rotate(30deg) scale(.8); } }
@keyframes bb-spark-c { 0% { opacity: 1; transform: scale(.3); } 100% { opacity: 0; transform: translate(.5em, -.25em) rotate(60deg) scale(.9); } }

.bb-play-title { width: clamp(112px, 25vmin, 172px); height: clamp(112px, 25vmin, 172px); animation: bb-breathe 2.2s ease-in-out infinite; }
.bb-play-ring {
  position: absolute; inset: -6px; border-radius: 50%; pointer-events: none;
  border: 6px solid rgba(255, 244, 220, .9);
  animation: bb-ring 2.2s ease-out infinite;
}
/* Upright screens: drop the logo below the gear. */
@media (max-aspect-ratio: 1/1) {
  .bb-title-centre { padding-top: calc(var(--bb-safe-t) + 58px); }
}
/* Wide screens: the sloth stands in the middle, so the play button sits beside him, not on him. */
@media (min-aspect-ratio: 5/4) {
  .bb-title-centre { justify-content: flex-start; }
  .bb-play-title { position: absolute; left: 50%; bottom: calc(var(--bb-safe-b) + 9vh); margin-left: clamp(90px, 15vw, 260px); }
}
@keyframes bb-breathe { 0%, 100% { scale: 1; } 50% { scale: 1.055; } }
@keyframes bb-ring { 0% { transform: scale(1); opacity: .9; } 75%, 100% { transform: scale(1.42); opacity: 0; } }

/* ---- Pause and settings ----------------------------------------------------------------- */
.bb-pause {
  pointer-events: auto; overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y;
  display: flex;
  padding: var(--bb-safe-t) var(--bb-safe-r) var(--bb-safe-b) var(--bb-safe-l);
  background: rgba(52, 34, 22, .4);
  -webkit-backdrop-filter: blur(12px) saturate(.85);
  backdrop-filter: blur(12px) saturate(.85);
}
.bb-sheet {
  margin: auto; width: min(520px, 100%);
  display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; align-items: center;
  gap: clamp(14px, 3.2vh, 30px);
  padding: 4px 0 10px;
}
.bb-sheet-main { display: flex; flex-direction: column; align-items: center; gap: clamp(14px, 3vh, 26px); width: 100%; }
.bb-play-pause { width: clamp(92px, 21vmin, 140px); height: clamp(92px, 21vmin, 140px); }
.bb-back { position: absolute; top: var(--bb-safe-t); left: var(--bb-safe-l); }
.bb-presets { display: flex; justify-content: center; gap: clamp(10px, 3vw, 22px); }
.bb-card-cell { display: flex; flex-direction: column; align-items: center; gap: 9px; }
.bb-card {
  --card: clamp(72px, min(24vw, 19vh), 124px);
  width: var(--card); height: var(--card); border-radius: 30%; padding: 7%;
}
.bb-card .bb-svg { transform-origin: 50% 70%; }
.bb-card.is-picked { background: #FFE2BF; border-color: #A8401F; --lip: var(--bb-coral-lip); }
.bb-card.is-picked::before {
  content: ""; position: absolute; right: -9px; top: -9px; width: 28px; height: 28px; border-radius: 50%;
  background: var(--bb-leaf) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 12.5l4 4 8-9' fill='none' stroke='%23FFF4DC' stroke-width='3.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center / 80% no-repeat;
  border: 3px solid var(--bb-ink); box-sizing: border-box;
  animation: bb-pop .35s cubic-bezier(.3, 1.8, .5, 1);
}
.bb-card.is-boing .bb-svg { animation: bb-boing .55s cubic-bezier(.3, 1.6, .5, 1); }
.bb-card-bonkers.is-boing .bb-svg { animation: bb-boing-wild .6s ease-out; }
.bb-card-calm.is-boing .bb-svg { animation: bb-boing-calm .8s ease-in-out; }
@keyframes bb-boing { 0% { scale: 1; } 25% { scale: 1.16 .86; } 55% { scale: .94 1.08; } 100% { scale: 1; } }
@keyframes bb-boing-wild { 0%, 100% { rotate: 0deg; scale: 1; } 15% { rotate: -12deg; scale: 1.12; } 35% { rotate: 10deg; } 55% { rotate: -7deg; } 75% { rotate: 4deg; } }
@keyframes bb-boing-calm { 0%, 100% { rotate: 0deg; translate: 0 0; } 45% { rotate: 7deg; translate: 0 4%; } }
@keyframes bb-pop { 0% { scale: .2; } 100% { scale: 1; } }
.bb-label {
  font-size: 12px; font-weight: 800; letter-spacing: .05em; line-height: 1;
  color: rgba(75, 52, 38, .7); text-align: center;
}
.bb-card-cell .bb-label { color: var(--bb-cream); text-shadow: 0 1px 2px rgba(30, 18, 10, .6); }

.bb-board {
  width: 100%; box-sizing: border-box;
  display: flex; flex-direction: column; gap: clamp(2px, 1.1vh, 10px);
  padding: clamp(8px, 2vh, 16px) clamp(12px, 3vw, 22px) clamp(10px, 2.2vh, 18px);
  background: var(--bb-cream); border: 3px solid var(--bb-ink); border-radius: 28px;
  box-shadow: 0 8px 0 var(--bb-cream-lip), 0 14px 26px rgba(40, 22, 12, .32), inset 0 3px 0 rgba(255, 255, 255, .6);
}
.bb-slider-row { display: flex; flex-direction: column; gap: 1px; }
.bb-slider {
  --v: 0;
  position: relative; display: grid; grid-template-columns: 38px minmax(0, 1fr) 38px; align-items: center; gap: 14px;
  height: 46px; padding: 0 2px; border-radius: 23px; outline: none; cursor: pointer; touch-action: none;
}
.bb-slider-end { width: 38px; height: 38px; }
.bb-track {
  position: relative; height: 18px; border-radius: 9px; box-sizing: border-box;
  background: #EBD5AF; border: 3px solid var(--bb-ink); box-shadow: inset 0 3px 0 rgba(75, 52, 38, .16);
}
.bb-track-fill {
  position: absolute; left: -1px; top: -1px; bottom: -1px; width: calc(var(--v) * 100% + 2px); border-radius: 8px;
  background: linear-gradient(#FF9A6E, var(--bb-coral)); transition: width .25s ease;
}
.bb-thumb {
  position: absolute; top: 50%; left: calc(var(--v) * 100%); width: 36px; height: 36px; margin: -18px 0 0 -18px;
  box-sizing: border-box; border-radius: 50%; background: var(--bb-cream); border: 3px solid var(--bb-ink);
  box-shadow: 0 4px 0 var(--bb-cream-lip), 0 6px 8px rgba(40, 22, 12, .25), inset 0 2px 0 #fff;
  transition: left .25s ease, transform .1s ease;
}
.bb-slider.is-dragging .bb-thumb, .bb-slider.is-dragging .bb-track-fill { transition: transform .1s ease; }
.bb-slider.is-dragging .bb-thumb { transform: scale(1.14); }
.bb-slider.is-nudged .bb-thumb { animation: bb-nudge .25s ease-out; }
@keyframes bb-nudge { 50% { scale: 1.15; } }
.bb-toggles { display: flex; justify-content: center; gap: 26px; padding-top: 6px; }
.bb-toggle-cell { display: flex; flex-direction: column; align-items: center; gap: 7px; }
.bb-toggle {
  --lift: 5px;
  display: flex; align-items: center; gap: 10px; height: 52px; padding: 0 10px 0 8px; border-radius: 26px;
}
.bb-toggle-icon { width: 36px; height: 36px; }
.bb-switch {
  position: relative; width: 56px; height: 30px; box-sizing: border-box; border-radius: 15px;
  background: #E3CDA6; border: 3px solid var(--bb-ink); transition: background-color .2s;
}
.bb-knob {
  position: absolute; top: 2px; left: 2px; width: 20px; height: 20px; box-sizing: border-box; border-radius: 50%;
  background: var(--bb-cream); border: 3px solid var(--bb-ink); transition: transform .22s cubic-bezier(.3, 1.5, .5, 1);
}
.bb-toggle[aria-checked="true"] .bb-switch { background: var(--bb-leaf); }
.bb-toggle[aria-checked="true"] .bb-knob { transform: translateX(26px); }
.bb-toggle.is-refused { animation: bb-wiggle .45s ease-in-out; }
@keyframes bb-wiggle { 20% { rotate: -5deg; } 40% { rotate: 4deg; } 60% { rotate: -3deg; } 80% { rotate: 2deg; } }

/* Short screens, such as a small phone upright or any phone sideways: everything a little tighter. */
@media (max-height: 640px) {
  .bb-sheet { gap: 12px; padding: 0; }
  .bb-sheet-main { gap: 12px; }
  .bb-play-pause { width: 80px; height: 80px; }
  .bb-card { --card: clamp(64px, min(22vw, 19vh), 96px); }
  .bb-card-cell { gap: 7px; }
  .bb-board { gap: 2px; padding: 6px 14px 8px; }
  .bb-slider { height: 40px; grid-template-columns: 32px minmax(0, 1fr) 32px; gap: 12px; }
  .bb-slider-end { width: 32px; height: 32px; }
  .bb-thumb { width: 32px; height: 32px; margin: -16px 0 0 -16px; }
  .bb-toggles { padding-top: 2px; }
  .bb-toggle { height: 46px; }
}
@media (min-aspect-ratio: 5/4) {
  .bb-sheet { width: min(940px, 100%); grid-template-columns: auto minmax(270px, 420px); column-gap: clamp(20px, 5vw, 64px); }
}

/* ---- HUD -------------------------------------------------------------------------------- */
.bb-hud-corner { position: absolute; top: var(--bb-safe-t); left: var(--bb-safe-l); display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
.bb-gongs { display: flex; gap: 3px; filter: drop-shadow(0 2px 2px rgba(40, 22, 12, .4)); }
.bb-gong { display: block; width: clamp(34px, 4.2vmin, 42px); height: clamp(34px, 4.2vmin, 42px); transform-origin: 50% 12%; }
.bb-gong-disc { fill: #C9B394; transition: fill .3s; }
.bb-gong-boss { fill: #B39C7C; transition: fill .3s; }
.bb-gong-shine { opacity: 0; transition: opacity .3s; }
.bb-gong .bb-svg { opacity: .78; transition: opacity .3s; }
.bb-gong.is-lit .bb-svg { opacity: 1; }
.bb-gong.is-lit .bb-gong-disc { fill: var(--bb-gold); }
.bb-gong.is-lit .bb-gong-boss { fill: #FFE7A3; }
.bb-gong.is-lit .bb-gong-shine { opacity: 1; }
.bb-gong.is-lit .bb-svg { filter: drop-shadow(0 0 5px rgba(255, 205, 90, .95)); }
.bb-gong.is-ring { animation: bb-gong-ring 1s cubic-bezier(.3, 1.5, .5, 1); }
@keyframes bb-gong-ring { 0% { scale: .6; } 25% { scale: 1.45; rotate: -14deg; } 50% { scale: 1.1; rotate: 10deg; } 72% { rotate: -5deg; } 100% { scale: 1; rotate: 0deg; } }
.bb-gongs.is-festival .bb-gong { animation: bb-hop .9s ease-in-out infinite; animation-delay: calc(var(--i) * .11s); }
@keyframes bb-hop { 0%, 100% { translate: 0 0; } 45% { translate: 0 -6px; } }

.bb-chain { --heat: 0; display: flex; align-items: center; gap: 6px; height: 34px; opacity: 0; transition: opacity 1.3s ease; }
.bb-chain.is-live { opacity: 1; transition-duration: .12s; }
.bb-chain-stick { position: relative; display: flex; align-items: center; height: 26px; padding: 0 12px 0 9px; }
.bb-chain-stick::before {
  content: ""; position: absolute; left: 0; right: 0; top: 50%; height: 9px; margin-top: -4.5px; box-sizing: border-box;
  border-radius: 5px; background: #C98A52; border: 2.5px solid var(--bb-ink);
  box-shadow: 0 2px 2px rgba(40, 22, 12, .35);
}
.bb-beads { position: relative; display: flex; gap: 2px; }
.bb-bead {
  --size: 18px;
  width: var(--size); height: var(--size); border-radius: 50%; box-sizing: border-box;
  border: 2.5px solid var(--bb-ink);
  background: radial-gradient(circle at 34% 30%, #FFE0CC 0 16%, #FF8A5C 42%, #D9572E 100%);
  box-shadow: 0 0 calc(var(--heat) * 12px) calc(var(--heat) * 2px) rgba(255, 196, 90, .9);
  opacity: 0; scale: .3; transition: opacity .15s, scale .22s cubic-bezier(.3, 1.6, .5, 1);
}
.bb-bead.is-on { opacity: 1; scale: 1; }
.bb-chain.is-jiggle .bb-bead.is-on { animation: bb-jiggle .42s ease-out; animation-delay: calc(var(--i) * 18ms); }
.bb-chain .bb-bead.is-new { animation: bb-bead-new .38s cubic-bezier(.3, 1.8, .5, 1); animation-delay: 0s; }
@keyframes bb-jiggle { 0%, 100% { translate: 0 0; } 30% { translate: 0 -5px; } 62% { translate: 0 2px; } }
@keyframes bb-bead-new { 0% { scale: .2; translate: 0 -10px; } 100% { scale: 1; translate: 0 0; } }
.bb-chain-count {
  min-width: 34px; height: 34px; padding: 0 6px; box-sizing: border-box; border-radius: 17px;
  display: grid; place-items: center;
  background: var(--bb-coral); border: 3px solid var(--bb-ink); box-shadow: 0 3px 0 var(--bb-coral-lip);
  color: var(--bb-cream); font-size: 18px; font-weight: 900; line-height: 1;
  -webkit-text-stroke: 1px var(--bb-ink);
  opacity: 0; scale: .4; transition: opacity .2s, scale .2s;
}
.bb-chain-count.is-on { opacity: 1; scale: 1; }
.bb-chain-count.is-pop { animation: bb-count-pop .4s cubic-bezier(.3, 1.8, .5, 1); }
@keyframes bb-count-pop { 0% { scale: 1.6; rotate: -10deg; } 100% { scale: 1; rotate: 0deg; } }
.bb-pausebtn { position: absolute; top: var(--bb-safe-t); right: var(--bb-safe-r); opacity: .94; --lift: 5px; }
.bb-sound-help {
  position: absolute; z-index: 20; top: var(--bb-safe-t); left: 50%; translate: -50% 0;
  width: 52px; height: 52px; --lift: 5px; animation: bb-sound-help 1.2s ease-in-out infinite;
}
.bb-sound-help .bb-svg { width: 34px; height: 34px; }
@keyframes bb-sound-help { 0%, 100% { scale: 1; } 50% { scale: 1.1; } }
@media (max-width: 360px) { .bb-bead { --size: 15px; } }

/* ---- Hints ------------------------------------------------------------------------------ */
.bb-hint {
  position: absolute; left: 0; top: 0; pointer-events: none;
  opacity: 0; transition: opacity .55s ease;
}
.bb-hint.is-shown { opacity: .94; transition-delay: .35s; }
.bb-hint.is-done { opacity: 0; transition: opacity .35s ease; }
.bb-hint-inner {
  display: flex; align-items: center; gap: 6px; padding: 7px 12px;
  background: rgba(255, 244, 220, .86); border: 3px solid var(--bb-ink); border-radius: 22px;
  box-shadow: 0 5px 0 rgba(215, 185, 133, .9), 0 9px 16px rgba(40, 22, 12, .25);
  scale: .8; transition: scale .5s cubic-bezier(.3, 1.5, .5, 1);
}
.bb-hint.is-shown .bb-hint-inner { scale: 1; animation: bb-bob 2.6s ease-in-out infinite; }
.bb-hint.is-done .bb-hint-inner { scale: 1.25; animation: none; }
@keyframes bb-bob { 0%, 100% { translate: 0 0; } 50% { translate: 0 -5px; } }
.bb-hint.is-bare .bb-hint-inner { padding: 0; background: none; border: 0; box-shadow: none; filter: drop-shadow(0 3px 3px rgba(40, 22, 12, .45)); }
.bb-hint.is-bare.is-shown .bb-hint-inner { animation: none; }
.bb-hint.is-bare .bb-hint-piece { width: 66px; height: 66px; }
.bb-hint-piece { display: block; width: 44px; height: 44px; }
.bb-hint-piece.is-wide { width: 88px; }
.bb-hint-piece.is-curve { width: 58px; }
.bb-hint-piece.is-ride { width: 74px; height: 48px; }
.bb-hint-piece.is-flame { width: 38px; height: 46px; }
.bb-hint-piece.is-narrow { width: 22px; margin-left: -4px; }
.bb-hint-piece.is-ghost { opacity: .7; }
.bb-hint-then { width: 0; height: 0; border-left: 9px solid rgba(75, 52, 38, .6); border-top: 7px solid transparent; border-bottom: 7px solid transparent; margin: 0 2px; }
.bb-hint-piece.is-tap { animation: bb-tap 1.3s ease-in-out infinite; }
.bb-hint-piece.is-double { animation: bb-double 1.5s ease-in-out infinite; }
.bb-hint-piece.is-late { animation-delay: .16s; }
.bb-hint-piece.is-push, .bb-hint-piece.is-hold { animation: bb-push 1.4s ease-in-out infinite; }
.bb-hint-piece.is-lift { animation: bb-lift 1.8s ease-in-out infinite; }
.bb-hint-piece.is-curve { animation: bb-sway 1.8s ease-in-out infinite; }
@keyframes bb-tap { 0%, 45%, 100% { translate: 0 0; scale: 1; } 22% { translate: 0 3px; scale: .9; } }
@keyframes bb-double { 0%, 60%, 100% { translate: 0 0; scale: 1; } 12%, 36% { translate: 0 3px; scale: .9; } 24% { translate: 0 0; scale: 1; } }
@keyframes bb-push { 0%, 100% { translate: 0 0; } 50% { translate: 0 -4px; } }
@keyframes bb-lift { 0%, 100% { translate: 0 2px; opacity: 1; } 60% { translate: 0 -6px; opacity: .45; } }
@keyframes bb-sway { 0%, 100% { translate: 0 0; } 50% { translate: 3px 0; } }

/* ---- Touch controls (inside the input surface) ------------------------------------------ */
.bb-touch {
  position: absolute; inset: 0; pointer-events: none;
  opacity: 0; visibility: hidden; transition: opacity .45s ease, visibility 0s linear .45s;
}
.bb-touch.is-shown { opacity: 1; visibility: visible; transition: opacity .45s ease, visibility 0s; }
.bb-touch-btn {
  position: absolute; box-sizing: border-box; display: grid; place-items: center;
  margin: 0; padding: 0; appearance: none; -webkit-appearance: none; outline: none;
  border: 4px solid var(--bb-ink); border-radius: 50%;
  pointer-events: auto; touch-action: none; -webkit-touch-callout: none;
  transition: transform 28ms ease-out, box-shadow 28ms ease-out, background-color .2s;
}
.bb-touch.is-shown .bb-touch-btn { pointer-events: auto; }
.bb-touch:not(.is-shown) .bb-touch-btn { pointer-events: none; }
.bb-touch-whack {
  width: 112px; height: 112px; right: var(--bb-safe-r); bottom: calc(var(--bb-safe-b) + 8px);
  background: radial-gradient(circle at 38% 30%, #FF9C74, var(--bb-coral) 60%);
  box-shadow: 0 8px 0 var(--bb-coral-lip), 0 13px 18px rgba(40, 22, 12, .32), inset 0 4px 0 rgba(255, 255, 255, .35);
}
.bb-touch-whack .bb-face-icon { width: 66px; height: 66px; margin: 2px 0 0 -2px; }
.bb-touch-jump {
  width: 76px; height: 76px; right: calc(var(--bb-safe-r) + 100px); bottom: calc(var(--bb-safe-b) + 104px);
  background: var(--bb-cream);
  box-shadow: 0 6px 0 var(--bb-cream-lip), 0 10px 14px rgba(40, 22, 12, .3), inset 0 3px 0 rgba(255, 255, 255, .6);
}
.bb-touch-jump.is-air { background: #E7F6D2; }
.bb-touch-whack.is-down { transform: translateY(7px); box-shadow: 0 1px 0 var(--bb-coral-lip), 0 3px 6px rgba(40, 22, 12, .3), inset 0 4px 0 rgba(255, 255, 255, .25); }
.bb-touch-jump.is-down { transform: translateY(5px); box-shadow: 0 1px 0 var(--bb-cream-lip), 0 3px 6px rgba(40, 22, 12, .3), inset 0 3px 0 rgba(255, 255, 255, .5); }
.bb-touch-btn::after {
  content: ""; position: absolute; inset: -6px; border-radius: 50%; pointer-events: none;
  border: 5px solid rgba(255, 244, 220, .95); opacity: 0;
}
.bb-touch-btn.is-pop::after { animation: bb-tap-ring .34s ease-out; }
@keyframes bb-tap-ring { 0% { opacity: .95; transform: scale(.95); } 100% { opacity: 0; transform: scale(1.35); } }
.bb-touch-btn.is-hinting { animation: bb-hint-pulse 1.3s ease-in-out infinite; }
@keyframes bb-hint-pulse { 0%, 100% { scale: 1; } 50% { scale: 1.09; } }
.bb-face-icon { display: block; pointer-events: none; }
.bb-jump-up, .bb-jump-leaf { position: absolute; width: 46px; height: 46px; transition: opacity .14s ease, scale .26s cubic-bezier(.3, 1.6, .5, 1), rotate .26s ease; }
.bb-jump-leaf { opacity: 0; scale: .4; rotate: -40deg; }
.bb-touch-jump.is-air .bb-jump-up { opacity: 0; scale: .4; }
.bb-touch-jump.is-air .bb-jump-leaf { opacity: 1; scale: 1; rotate: 0deg; }
.bb-stick { position: absolute; left: 0; top: 0; width: 0; height: 0; opacity: 0; pointer-events: none; transition: opacity .18s ease; }
.bb-stick.is-active { opacity: 1; transition: none; }
.bb-stick::before {
  content: ""; position: absolute; left: -56px; top: -56px; width: 112px; height: 112px; box-sizing: border-box; border-radius: 50%;
  border: 4px solid rgba(255, 244, 220, .9); background: rgba(75, 52, 38, .2);
  box-shadow: 0 0 0 2px rgba(75, 52, 38, .35), inset 0 0 0 2px rgba(75, 52, 38, .25);
}
.bb-stick.is-active::before { animation: bb-pop .12s ease-out; }
.bb-stick-knob {
  position: absolute; left: -28px; top: -28px; width: 56px; height: 56px; box-sizing: border-box; border-radius: 50%;
  background: var(--bb-cream); border: 4px solid var(--bb-ink);
  box-shadow: 0 5px 0 var(--bb-cream-lip), 0 8px 12px rgba(40, 22, 12, .3);
}
.bb-stick-rest {
  position: absolute; left: calc(var(--bb-safe-l) + 24px); bottom: calc(var(--bb-safe-b) + 24px);
  width: 112px; height: 112px; box-sizing: border-box; border-radius: 50%; pointer-events: none;
  border: 4px dashed rgba(255, 244, 220, .6); transition: opacity .25s ease;
}
.bb-stick-rest::after {
  content: ""; position: absolute; left: 50%; top: 50%; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%;
  background: rgba(255, 244, 220, .38); border: 3px solid rgba(75, 52, 38, .25); box-sizing: border-box;
}
.bb-stick-rest.is-hidden { opacity: 0; }

/* ---- Accessibility preferences ---------------------------------------------------------- */
@media (prefers-reduced-motion: reduce) {
  .bb-ui *, .bb-ui *::before, .bb-ui *::after, .bb-touch *, .bb-touch *::before, .bb-touch *::after { animation: none !important; }
  .bb-logo-stick, .bb-logo-star { display: none; }
}
@media (prefers-contrast: more) {
  :root { --bb-ink: #1E120A; }
  .bb-pause { background: rgba(24, 14, 8, .88); -webkit-backdrop-filter: none; backdrop-filter: none; }
  .bb-btn, .bb-touch-btn, .bb-board, .bb-hint-inner { border-width: 4px; }
  .bb-hint.is-shown { opacity: 1; }
  .bb-hint-inner { background: var(--bb-cream); }
  .bb-label { color: #1E120A; font-size: 13px; }
  .bb-card-cell .bb-label { color: #FFFFFF; }
  .bb-gong-disc { fill: var(--bb-cream); }
  .bb-gong .bb-svg { opacity: 1; }
  .bb-title { background: rgba(24, 14, 8, .3); }
  .bb-stick-rest { border-color: #FFFFFF; }
  .bb-focusable::after { border-width: 5px; }
}
@media (forced-colors: active) {
  .bb-btn, .bb-touch-btn, .bb-board { border-color: ButtonText; }
  .bb-focusable:focus::after { border-color: Highlight; opacity: 1; }
}
`;

export const STYLE_ID = 'bb-ui-style';

export function injectStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}
