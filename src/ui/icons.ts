/**
 * Every picture in the interface, hand-drawn as inline SVG strings. Line work is dark brown,
 * fills are cream, coral, leaf and gold, so the icons read like painted wooden toys.
 */

export const INK = '#4B3426';
export const CREAM = '#FFF4DC';
export const CORAL = '#FF7A4D';
export const CORAL_DARK = '#D9572E';
export const LEAF = '#6CC24A';
export const LEAF_DARK = '#3F9A3E';
export const GOLD = '#FFC145';
export const WOOD = '#C98A52';
const FUR = '#8A6A4E';
const FUR_DARK = '#6E523B';
const FACE = '#F6E6C8';
const PATCH = '#4A3426';
const EYE = '#1E140E';
const SKY = '#2A6FDB';

const LINE = `stroke="${INK}" stroke-linecap="round" stroke-linejoin="round"`;

function svg(viewBox: string, body: string, cls = ''): string {
  return `<svg class="bb-svg ${cls}" viewBox="${viewBox}" aria-hidden="true" focusable="false">${body}</svg>`;
}

const f = (n: number): string => (Math.round(n * 100) / 100).toString();

/** Closed star outline with n points. */
function starPath(cx: number, cy: number, outer: number, inner: number, points = 5, turn = -Math.PI / 2): string {
  let d = '';
  for (let i = 0; i < points * 2; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const a = turn + (i * Math.PI) / points;
    d += `${i === 0 ? 'M' : 'L'}${f(cx + Math.cos(a) * r)} ${f(cy + Math.sin(a) * r)}`;
  }
  return `${d}Z`;
}

/** A shaggy circle: soft bumps between radius r and r + depth. */
function furPath(cx: number, cy: number, r: number, bumps: number, depth: number, phase = 0): string {
  let d = '';
  for (let i = 0; i <= bumps; i += 1) {
    const a = phase + (i / bumps) * Math.PI * 2;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) {
      d += `M${f(x)} ${f(y)}`;
      continue;
    }
    const mid = phase + ((i - 0.5) / bumps) * Math.PI * 2;
    d += `Q${f(cx + Math.cos(mid) * (r + depth))} ${f(cy + Math.sin(mid) * (r + depth))} ${f(x)} ${f(y)}`;
  }
  return `${d}Z`;
}

function gearPath(cx: number, cy: number, outer: number, inner: number, teeth: number): string {
  let d = '';
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i += 1) {
    const a = i * step;
    const pts: Array<[number, number]> = [
      [a - step * 0.27, inner], [a - step * 0.17, outer], [a + step * 0.17, outer], [a + step * 0.27, inner],
    ];
    for (const [angle, r] of pts) {
      d += `${d ? 'L' : 'M'}${f(cx + Math.cos(angle) * r)} ${f(cy + Math.sin(angle) * r)}`;
    }
  }
  return `${d}Z`;
}

/** A thick line with a dark outline: draw the ink stroke first, the colour on top. */
function outlined(d: string, colour: string, width: number, outline = 3): string {
  return `<path d="${d}" fill="none" ${LINE} stroke-width="${width + outline * 2}"/>`
    + `<path d="${d}" fill="none" stroke="${colour}" stroke-linecap="round" stroke-linejoin="round" stroke-width="${width}"/>`;
}

function arrowHead(x: number, y: number, angle: number, size: number, colour: string): string {
  const back = angle + Math.PI;
  const l = [x + Math.cos(back - 0.55) * size, y + Math.sin(back - 0.55) * size];
  const r = [x + Math.cos(back + 0.55) * size, y + Math.sin(back + 0.55) * size];
  const tip = [x + Math.cos(angle) * size * 0.35, y + Math.sin(angle) * size * 0.35];
  return `<path d="M${f(l[0]!)} ${f(l[1]!)}L${f(tip[0]!)} ${f(tip[1]!)}L${f(r[0]!)} ${f(r[1]!)}Z" fill="${colour}" ${LINE} stroke-width="3"/>`;
}

// ---------------------------------------------------------------------------------------------
// Buttons and HUD

export const playIcon = (): string => svg('0 0 48 48',
  `<path d="M18 11.5Q16 10.4 16 12.8V35.2Q16 37.6 18 36.5L37 25.6Q39 24 37 22.4Z" fill="${CREAM}" ${LINE} stroke-width="3.2"/>`);

export const pauseIcon = (): string => svg('0 0 48 48',
  `<rect x="13" y="11" width="8" height="26" rx="4" fill="${CREAM}" ${LINE} stroke-width="3"/>`
  + `<rect x="27" y="11" width="8" height="26" rx="4" fill="${CREAM}" ${LINE} stroke-width="3"/>`);

export const gearIcon = (): string => svg('0 0 48 48',
  `<path d="${gearPath(24, 24, 18, 13.5, 8)}" fill="${CREAM}" ${LINE} stroke-width="3"/>`
  + `<circle cx="24" cy="24" r="5.5" fill="${WOOD}" ${LINE} stroke-width="3"/>`);

export const backIcon = (): string => svg('0 0 48 48',
  `<path d="M28 12 16 24l12 12" fill="none" ${LINE} stroke-width="6"/>`);

export const reloadIcon = (): string => svg('0 0 48 48',
  `<path d="M36 24a12 12 0 1 1-3.5-8.5" fill="none" ${LINE} stroke-width="5"/>`
  + `<path d="M34 8v9h-9" fill="none" ${LINE} stroke-width="5"/>`);

/** The knobbly stick with a star bursting off its tip. */
export const stickStarIcon = (): string => svg('0 0 64 64',
  outlined('M12 54 L40 22', WOOD, 7)
  + `<circle cx="21" cy="43.5" r="3.4" fill="${WOOD}" ${LINE} stroke-width="2.6"/>`
  + `<circle cx="31" cy="32.5" r="3" fill="${WOOD}" ${LINE} stroke-width="2.6"/>`
  + `<path d="${starPath(46, 17, 13, 6, 5, -Math.PI / 2 + 0.2)}" fill="${GOLD}" ${LINE} stroke-width="3"/>`
  + `<path d="M57 32l4 2M54 37l2 4M30 9l-2-4" fill="none" ${LINE} stroke-width="3"/>`);

export const jumpIcon = (): string => svg('0 0 48 48',
  `<path d="M24 7 38 22H30V33H18V22H10Z" fill="${LEAF}" ${LINE} stroke-width="3.2"/>`
  + `<path d="M12 41H36" fill="none" ${LINE} stroke-width="3.5"/>`);

export const leafIcon = (): string => svg('0 0 48 48',
  `<path d="M24 5C37 11 42 26 32 37C27 42 20 42 15 39C7 29 11 14 24 5Z" fill="${LEAF}" ${LINE} stroke-width="3"/>`
  + `<path d="M15 39Q21 26 26 12M19 30l-5-4M21 24l7-3M23 18l-4-4" fill="none" stroke="${LEAF_DARK}" stroke-width="2.4" stroke-linecap="round"/>`
  + `<path d="M15 39 10 44" fill="none" ${LINE} stroke-width="3.2"/>`);

/** A friendly sloth sitting in the woven saddle of a little coral dragon. */
export const rideIcon = (): string => svg('0 0 88 56',
  `<path d="M19 39Q8 35 5 25Q15 29 23 23" fill="${CORAL}" ${LINE} stroke-width="3"/>`
  + `<ellipse cx="48" cy="37" rx="29" ry="14" fill="${CORAL}" ${LINE} stroke-width="3"/>`
  + `<path d="M66 31Q78 20 84 27Q88 34 77 38" fill="${CORAL}" ${LINE} stroke-width="3"/>`
  + `<path d="M72 24l3-7 5 7M56 25l3-8 5 9" fill="${GOLD}" ${LINE} stroke-width="2.5"/>`
  + `<path d="M31 35Q47 25 61 35L57 42H34Z" fill="${LEAF}" ${LINE} stroke-width="2.6"/>`
  + `<ellipse cx="45" cy="22" rx="11" ry="13" fill="${FUR}" ${LINE} stroke-width="2.8"/>`
  + `<ellipse cx="45" cy="23" rx="8" ry="9" fill="${FACE}" stroke="${FUR_DARK}" stroke-width="1.8"/>`
  + `<path d="M39 22q3 3 6 0M47 22q3 3 5 0" fill="none" ${LINE} stroke-width="1.8"/>`
  + `<circle cx="75" cy="29" r="2.3" fill="${EYE}"/><circle cx="76" cy="28" r=".8" fill="#fff"/>`
  + `<path d="M29 44l-3 8M59 45l3 7" fill="none" ${LINE} stroke-width="5"/>`);

export const flameIcon = (): string => svg('0 0 48 56',
  `<path d="M25 4C29 15 39 18 38 32C37 44 31 51 22 51C12 51 7 44 9 34C11 25 18 22 18 13C23 17 25 20 25 25C30 20 30 13 25 4Z" fill="${CORAL}" ${LINE} stroke-width="3"/>`
  + `<path d="M24 28C27 34 30 36 28 42C27 46 24 48 20 46C16 44 16 40 18 36C20 33 22 31 24 28Z" fill="${GOLD}" ${LINE} stroke-width="2"/>`);

/** A little gong on a curved wooden frame. The disc, boss and shine are styled lit or unlit by CSS. */
export const gongIcon = (): string => svg('0 0 40 40',
  `<path d="M7 38V9M33 38V9" fill="none" ${LINE} stroke-width="3.4"/>`
  + `<path d="M3 9Q20 3 37 9" fill="none" ${LINE} stroke-width="4"/>`
  + `<path d="M15 7.5 17 12M25 7.5 23 12" fill="none" ${LINE} stroke-width="2"/>`
  + `<circle class="bb-gong-disc" cx="20" cy="23" r="10.5" ${LINE} stroke-width="2.8"/>`
  + `<circle class="bb-gong-boss" cx="20" cy="23" r="3.6" ${LINE} stroke-width="2"/>`
  + `<path class="bb-gong-shine" d="M13.5 20a7.5 7.5 0 0 1 4.5-4.5" fill="none" stroke="#FFFBEF" stroke-width="2.4" stroke-linecap="round"/>`);

// ---------------------------------------------------------------------------------------------
// Device pictures for the ghost hints

export function keyCap(label: string, width = 48): string {
  const glyph = label === 'up'
    ? `<path d="M${width / 2} 13l-7 8h4.5v7h5v-7H${width / 2 + 7}Z" fill="${INK}" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/>`
    : label === 'right'
      ? `<path d="M${width / 2 + 8} 20.5l-8-7v4.5h-7v5h7v4.5Z" fill="${INK}" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/>`
      : label === 'space'
      ? `<path d="M${width / 2 - 14} 17v6h28v-6" fill="none" ${LINE} stroke-width="3"/>`
        : `<text x="${width / 2}" y="26.5" text-anchor="middle" font-size="17" font-weight="800" fill="${INK}" font-family="ui-rounded, 'SF Pro Rounded', Nunito, system-ui, sans-serif">${label}</text>`;
  return svg(`0 0 ${width} 48`,
    `<rect x="4" y="8" width="${width - 8}" height="34" rx="9" fill="#D8BC8E" ${LINE} stroke-width="3"/>`
    + `<rect x="7.5" y="7" width="${width - 15}" height="27" rx="7" fill="${CREAM}" stroke="${INK}" stroke-width="2"/>`
    + glyph, 'bb-key');
}

export const mouseLeftIcon = (): string => svg('0 0 40 48',
  `<rect x="7" y="6" width="26" height="38" rx="13" fill="${CREAM}" ${LINE} stroke-width="3"/>`
  + `<path d="M20 6.5V20H7.5V18A12.5 12.5 0 0 1 20 6.5Z" fill="${CORAL}" ${LINE} stroke-width="2.6"/>`
  + `<path d="M7.5 20H32.5" fill="none" ${LINE} stroke-width="2.6"/>`);

/** Four face buttons in a diamond with one lit. */
export function padButtonsIcon(lit: 'A' | 'X'): string {
  const spots: Array<[string, number, number]> = [['Y', 24, 10], ['B', 38, 24], ['A', 24, 38], ['X', 10, 24]];
  let body = '';
  for (const [name, x, y] of spots) {
    const on = name === lit;
    body += `<circle cx="${x}" cy="${y}" r="${on ? 8.6 : 6.6}" fill="${on ? CORAL : CREAM}" ${LINE} stroke-width="2.6"/>`;
    if (on) body += `<text x="${x}" y="${y + 4.5}" text-anchor="middle" font-size="12" font-weight="900" fill="${CREAM}" font-family="ui-rounded, Nunito, system-ui, sans-serif">${name}</text>`;
  }
  return svg('0 0 48 48', body, 'bb-pad');
}

/** A thumbstick, pushed up or let go back to the middle. */
export function padStickIcon(state: 'up' | 'free' | 'right'): string {
  const knobY = state === 'up' ? 18 : 27;
  const knobX = state === 'right' ? 31 : 24;
  const extra = state === 'up'
    ? `<path d="M24 4v6" fill="none" ${LINE} stroke-width="3"/>${arrowHead(24, 5, -Math.PI / 2, 7, INK)}`
    : state === 'right'
      ? `<path d="M36 12h6" fill="none" ${LINE} stroke-width="3"/>${arrowHead(43, 12, 0, 7, INK)}`
      : `<path d="M10 14l4 4M38 14l-4 4" fill="none" ${LINE} stroke-width="3"/>`;
  return svg('0 0 48 48',
    `<ellipse cx="24" cy="32" rx="17" ry="11" fill="#D8BC8E" ${LINE} stroke-width="3"/>`
    + `<path d="M24 32L${knobX} ${knobY + 4}" fill="none" ${LINE} stroke-width="5"/>`
    + `<ellipse cx="${knobX}" cy="${knobY}" rx="10" ry="6.5" fill="${CORAL}" ${LINE} stroke-width="3"/>`
    + extra);
}

/** A hand tapping with one finger, with one or two ripples at the fingertip. */
export function thumbIcon(taps: 0 | 1 | 2 = 1): string {
  let ripple = '';
  if (taps >= 1) ripple += `<path class="bb-ripple1" d="M13.5 9a9 9 0 0 1 16 0" fill="none" ${LINE} stroke-width="3"/>`;
  if (taps >= 2) ripple += `<path class="bb-ripple2" d="M8.5 7a15 15 0 0 1 26 0" fill="none" ${LINE} stroke-width="3"/>`;
  return svg('0 0 48 48',
    ripple
    + `<g transform="rotate(-12 26 30)">`
    + `<rect x="15" y="25" width="27" height="21" rx="9" fill="${CREAM}" ${LINE} stroke-width="3"/>`
    + `<path d="M29 25.5v5M35.5 26v4.5" fill="none" ${LINE} stroke-width="2.4"/>`
    + `<rect x="16" y="10" width="11" height="27" rx="5.5" fill="${CREAM}" ${LINE} stroke-width="3"/>`
    + `<path d="M19 13.5q2.5-1.6 5 0" fill="none" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/>`
    + `</g>`,
    'bb-hand');
}

/** The touch stick with a thumb on it, pushed up or lifting off. */
export function touchStickIcon(state: 'up' | 'free' | 'right'): string {
  const knobY = state === 'up' ? 15 : 26;
  const knobX = state === 'right' ? 33 : 24;
  const lift = state === 'free'
    ? `<path d="M40 22V8" fill="none" ${LINE} stroke-width="3"/>${arrowHead(40, 7, -Math.PI / 2, 7, INK)}`
    : state === 'right'
      ? `<path d="M41 10h4" fill="none" ${LINE} stroke-width="3"/>${arrowHead(46, 10, 0, 6, INK)}`
      : `<path d="M24 6V2" fill="none" ${LINE} stroke-width="3"/>${arrowHead(24, 2, -Math.PI / 2, 6, INK)}`;
  return svg('0 0 48 48',
    `<circle cx="24" cy="26" r="17" fill="none" ${LINE} stroke-width="3" stroke-dasharray="1 6"/>`
    + `<circle cx="${knobX}" cy="${knobY}" r="9" fill="${state === 'free' ? CREAM : CORAL}" ${LINE} stroke-width="3"/>`
    + lift);
}

/** Flight path heading out, then dropping into a dive. */
export const diveCurveIcon = (): string => svg('0 0 64 48',
  outlined('M4 10C18 10 26 12 34 22S46 38 54 40', LEAF, 5, 2.5)
  + arrowHead(58, 41.5, 0.25, 11, LEAF));

/** Flight path dropping, then swooping back up. */
export const swoopCurveIcon = (): string => svg('0 0 64 48',
  outlined('M4 8C10 30 20 40 32 40S50 30 54 14', LEAF, 5, 2.5)
  + arrowHead(55.5, 10, -1.3, 11, LEAF));

/** Two tap marks: press it twice. */
export const twiceIcon = (): string => svg('0 0 24 48',
  `<path d="M5 14a8 8 0 0 1 14 0" fill="none" ${LINE} stroke-width="3"/>`
  + `<path d="M5 26a8 8 0 0 1 14 0" fill="none" ${LINE} stroke-width="3"/>`
  + `<circle cx="12" cy="36" r="3" fill="${INK}"/>`);

/** A little round sloth, belly up under a branch, for the climbing and hanging pictures. */
function tinySloth(cx: number, cy: number, r: number): string {
  return `<path d="${furPath(cx, cy, r, 9, 2)}" fill="${FUR}" ${LINE} stroke-width="2.4"/>`
    + `<ellipse cx="${cx}" cy="${cy + r * 0.15}" rx="${r * 0.62}" ry="${r * 0.5}" fill="${FACE}"/>`
    + `<circle cx="${cx - r * 0.28}" cy="${cy + r * 0.1}" r="${r * 0.13}" fill="${EYE}"/>`
    + `<circle cx="${cx + r * 0.28}" cy="${cy + r * 0.1}" r="${r * 0.13}" fill="${EYE}"/>`;
}

/** Hanging from a branch, then letting go and dropping clear of it. */
export const branchDropIcon = (): string => svg('0 0 64 48',
  `<path d="M2 9C14 7 26 11 40 9" fill="none" ${LINE} stroke-width="9"/>`
  + `<path d="M2 9C14 7 26 11 40 9" fill="none" stroke="${WOOD}" stroke-linecap="round" stroke-width="5"/>`
  + `<path d="M13 10v6M21 10v6" fill="none" ${LINE} stroke-width="2.6"/>`
  + tinySloth(17, 21, 7)
  + outlined('M28 22C38 22 46 26 52 38', GOLD, 4, 2.5)
  + arrowHead(54, 41.5, 1.1, 10, GOLD));

/** A trunk with him hugging it and an arrow going up it. */
export const climbIcon = (): string => svg('0 0 48 48',
  `<path d="M14 46C16 30 14 16 16 2H30C29 16 31 30 33 46Z" fill="${WOOD}" ${LINE} stroke-width="3"/>`
  + `<path d="M20 8q2 6 0 12M27 26q-2 6 0 12" fill="none" stroke="${INK}" stroke-opacity="0.45" stroke-width="2" stroke-linecap="round"/>`
  + tinySloth(23, 31, 7.5)
  + `<path d="M16 26l-4-4M30 26l4-4" fill="none" ${LINE} stroke-width="2.6"/>`
  + outlined('M41 34V12', LEAF, 4, 2.5)
  + arrowHead(41, 8, -Math.PI / 2, 10, LEAF));

/** A corkscrew: a barrel roll seen from behind and a little to the side. */
export const rollIcon = (): string => svg('0 0 64 48',
  outlined('M4 30C14 30 18 10 28 10S38 38 30 38S24 18 40 16S52 26 56 24', LEAF, 4.5, 2.5)
  + arrowHead(60, 22.5, -0.35, 10, LEAF));

/** The golden ribbon with a flight path joining it from above. */
export const ribbonIcon = (): string => svg('0 0 64 48',
  `<path d="M2 34C16 26 26 40 40 32S56 24 62 28V38C56 34 50 36 40 42S16 36 2 44Z" fill="${GOLD}" ${LINE} stroke-width="2.6"/>`
  + `<path d="M8 38l4-2-4-2M24 37l4-2-4-2M40 36l4-2-4-2" fill="none" stroke="${CORAL}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`
  + outlined('M8 6C20 6 26 14 30 26', LEAF, 4, 2.5)
  + arrowHead(31, 30, 1.25, 10, LEAF));

export const sparkIcon = (): string => svg('0 0 24 24',
  `<path d="${starPath(12, 12, 10, 4.2, 4, 0)}" fill="${GOLD}" ${LINE} stroke-width="2"/>`);

// ---------------------------------------------------------------------------------------------
// Settings pictures

export const thrillLowIcon = (): string => svg('0 0 48 48',
  outlined('M4 30C12 24 18 24 24 30S36 36 44 30', LEAF, 4, 2.5));

export const thrillHighIcon = (): string => svg('0 0 48 48',
  outlined('M3 40C14 40 16 8 26 8S34 30 28 30S24 18 34 14S44 30 46 40', CORAL, 4, 2.5)
  + `<path d="M8 12h6M5 19h6" fill="none" ${LINE} stroke-width="3"/>`);

export const shakeLowIcon = (): string => svg('0 0 48 48',
  `<rect x="11" y="12" width="26" height="24" rx="6" fill="${CREAM}" ${LINE} stroke-width="3"/>`
  + `<circle cx="24" cy="24" r="4" fill="${LEAF}" ${LINE} stroke-width="2.4"/>`);

export const shakeHighIcon = (): string => svg('0 0 48 48',
  `<rect x="12" y="12" width="24" height="24" rx="6" fill="${CREAM}" ${LINE} stroke-width="3" transform="rotate(-12 24 24)"/>`
  + `<circle cx="24" cy="24" r="4" fill="${CORAL}" ${LINE} stroke-width="2.4"/>`
  + `<path d="M5 14l3 4-3 4 3 4M43 22l-3 4 3 4-3 4" fill="none" ${LINE} stroke-width="3"/>`);

const SPEAKER = `<path d="M7 19H14L23 11V37L14 29H7Z" fill="${CREAM}" ${LINE} stroke-width="3"/>`;

export const soundLowIcon = (): string => svg('0 0 48 48',
  SPEAKER + `<path d="M29 21q2 3 0 6" fill="none" ${LINE} stroke-width="3"/>`);

export const soundHighIcon = (): string => svg('0 0 48 48',
  SPEAKER + `<path d="M29 19q4 5 0 10M34 15q7 9 0 18M39 11q10 13 0 26" fill="none" ${LINE} stroke-width="3"/>`);

export const musicLowIcon = (): string => svg('0 0 48 48',
  `<path d="M26 34V12l8 3" fill="none" ${LINE} stroke-width="3.2"/>`
  + `<ellipse cx="21" cy="34" rx="6" ry="4.6" fill="${LEAF}" ${LINE} stroke-width="3" transform="rotate(-18 21 34)"/>`);

export const musicHighIcon = (): string => svg('0 0 48 48',
  `<path d="M17 34V12L37 7V29" fill="none" ${LINE} stroke-width="3.2"/>`
  + `<path d="M17 17 37 12" fill="none" ${LINE} stroke-width="3.2"/>`
  + `<ellipse cx="12" cy="34" rx="6" ry="4.6" fill="${CORAL}" ${LINE} stroke-width="3" transform="rotate(-18 12 34)"/>`
  + `<ellipse cx="32" cy="29" rx="6" ry="4.6" fill="${CORAL}" ${LINE} stroke-width="3" transform="rotate(-18 32 29)"/>`
  + `<path d="${starPath(42, 40, 5, 2, 4, 0)}" fill="${GOLD}" ${LINE} stroke-width="1.8"/>`);

export const buzzIcon = (): string => svg('0 0 48 48',
  `<rect x="15" y="7" width="18" height="34" rx="5" fill="${CREAM}" ${LINE} stroke-width="3"/>`
  + `<path d="M21 35h6" fill="none" ${LINE} stroke-width="2.6"/>`
  + `<path d="M9 15l-3 3 3 3-3 3 3 3M39 15l3 3-3 3 3 3-3 3" fill="none" ${LINE} stroke-width="2.8"/>`);

export const tiltIcon = (): string => svg('0 0 48 48',
  `<rect x="15" y="9" width="18" height="30" rx="5" fill="${CREAM}" ${LINE} stroke-width="3" transform="rotate(-20 24 24)"/>`
  + `<path d="M8 36a20 20 0 0 0 10 7" fill="none" ${LINE} stroke-width="3"/>`
  + arrowHead(19, 43.4, 0.25, 7, INK)
  + `<path d="M40 12a20 20 0 0 0-10-7" fill="none" ${LINE} stroke-width="3"/>`
  + arrowHead(29, 4.6, Math.PI + 0.25, 7, INK));

// ---------------------------------------------------------------------------------------------
// Sloth faces for the three comfort presets

export type FaceKind = 'sleepy' | 'smiling' | 'wild';

function slothHead(tuft: string): string {
  return `<path d="${furPath(60, 62, 46, 22, 5)}" fill="${FUR}" ${LINE} stroke-width="3.5"/>`
    + tuft
    + `<path d="M60 30C84 30 98 46 98 64C98 84 82 98 60 98C38 98 22 84 22 64C22 46 36 30 60 30Z" fill="${FACE}" stroke="${FUR_DARK}" stroke-width="2"/>`;
}

const TUFT_CALM = `<path d="M50 20C48 10 58 6 62 12C66 6 76 10 72 20C66 24 56 24 50 20Z" fill="${LEAF}" ${LINE} stroke-width="3"/>`;
const TUFT_WILD = `<path d="M44 22 40 6 52 15 58 1 64 14 76 4 74 20C66 25 52 25 44 22Z" fill="${LEAF}" ${LINE} stroke-width="3"/>`;

function patches(droop: number): string {
  return `<ellipse cx="42" cy="60" rx="15" ry="9.5" fill="${PATCH}" transform="rotate(${-20 - droop} 42 60)"/>`
    + `<ellipse cx="78" cy="60" rx="15" ry="9.5" fill="${PATCH}" transform="rotate(${20 + droop} 78 60)"/>`;
}

function glossyEye(x: number, y: number, r: number): string {
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="${EYE}"/>`
    + `<circle cx="${x + r * 0.35}" cy="${y - r * 0.38}" r="${r * 0.36}" fill="#FFFFFF"/>`
    + `<circle cx="${x - r * 0.38}" cy="${y + r * 0.3}" r="${r * 0.17}" fill="#FFFFFF"/>`;
}

const NOSE = `<path d="M54 71Q60 67 66 71Q66 76 60 77Q54 76 54 71Z" fill="${EYE}"/>`
  + `<circle cx="58" cy="70.5" r="1.3" fill="#FFFFFF" opacity="0.7"/>`;

export function slothFace(kind: FaceKind): string {
  if (kind === 'sleepy') {
    return svg('0 0 120 120',
      slothHead(TUFT_CALM)
      + patches(6)
      + `<path d="M35 61Q42 66 49 61M71 61Q78 66 85 61" fill="none" stroke="${FACE}" stroke-width="3.2" stroke-linecap="round"/>`
      + NOSE
      + `<path d="M53 83Q60 87 67 83" fill="none" ${LINE} stroke-width="3.2"/>`
      + `<circle cx="34" cy="78" r="5" fill="#FF9F8A" opacity="0.45"/><circle cx="86" cy="78" r="5" fill="#FF9F8A" opacity="0.45"/>`
      + `<path d="M90 26h9l-9 10h9" fill="none" stroke="${SKY}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>`
      + `<path d="M102 10h7l-7 8h7" fill="none" stroke="${SKY}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>`,
      'bb-face bb-face-sleepy');
  }
  if (kind === 'smiling') {
    return svg('0 0 120 120',
      slothHead(TUFT_CALM)
      + patches(0)
      + glossyEye(43, 59, 6.6) + glossyEye(77, 59, 6.6)
      + NOSE
      + `<path d="M44 81Q60 96 76 81Q60 88 44 81Z" fill="#7A2E22" ${LINE} stroke-width="3"/>`
      + `<path d="M53 87Q60 91 67 87" fill="none" stroke="${CORAL}" stroke-width="3" stroke-linecap="round"/>`
      + `<circle cx="32" cy="76" r="5.5" fill="#FF9F8A" opacity="0.6"/><circle cx="88" cy="76" r="5.5" fill="#FF9F8A" opacity="0.6"/>`,
      'bb-face bb-face-smiling');
  }
  return svg('0 0 120 120',
    `<path d="M10 40l-7-3M8 56H1M12 72l-7 4M110 40l7-3M112 56h7M108 72l7 4" fill="none" ${LINE} stroke-width="3"/>`
    + slothHead(TUFT_WILD)
    + patches(-4)
    + `<path d="M31 42Q41 34 52 41M68 41Q79 34 89 42" fill="none" ${LINE} stroke-width="3.4"/>`
    + `<circle cx="42" cy="58" r="11" fill="#FFFFFF" ${LINE} stroke-width="3"/>`
    + `<circle cx="78" cy="58" r="12" fill="#FFFFFF" ${LINE} stroke-width="3"/>`
    + `<circle cx="45" cy="56" r="4.2" fill="${EYE}"/><circle cx="46.4" cy="54.6" r="1.4" fill="#FFFFFF"/>`
    + `<circle cx="75" cy="61" r="4.6" fill="${EYE}"/><circle cx="76.5" cy="59.5" r="1.5" fill="#FFFFFF"/>`
    + `<path d="M55 73Q60 70 65 73Q65 77 60 77.5Q55 77 55 73Z" fill="${EYE}"/>`
    + `<path d="M40 82Q60 110 80 82Z" fill="#7A2E22" ${LINE} stroke-width="3"/>`
    + `<path d="M44 83H76L74 88H46Z" fill="#FFFFFF"/>`
    + `<path d="M52 98Q60 92 68 98Q60 103 52 98Z" fill="${CORAL}"/>`,
    'bb-face bb-face-wild');
}
