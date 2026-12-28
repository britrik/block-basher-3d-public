import { gearIcon, playIcon, sparkIcon, WOOD, INK } from './icons';

const WORDS = ['SLUGGER', 'SLOTH'];
const BONK_EVERY_MIN = 3.2;
const BONK_EVERY_SPREAD = 1.6;
/** Time from the start of the swing to the stick touching the letter, matching the CSS. */
const CONTACT_MS = 300;

const STICK_SVG = `<svg class="bb-svg" viewBox="0 0 40 160" aria-hidden="true" focusable="false">
  <path d="M20 6C24 40 16 80 21 154" fill="none" stroke="${INK}" stroke-width="15" stroke-linecap="round"/>
  <path d="M20 6C24 40 16 80 21 154" fill="none" stroke="${WOOD}" stroke-width="9" stroke-linecap="round"/>
  <circle cx="21" cy="44" r="6" fill="${WOOD}" stroke="${INK}" stroke-width="3"/>
  <circle cx="18.5" cy="92" r="5.5" fill="${WOOD}" stroke="${INK}" stroke-width="3"/>
  <path d="M15 8C18 2 26 2 27 9" fill="#6CC24A" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/>
</svg>`;

/**
 * The title over the live world: chunky toy letters that wobble and now and then get a gentle
 * bonk from the sloth's stick, one huge play button, and a small gear.
 */
export class TitleScreen {
  readonly element: HTMLElement;
  readonly play: HTMLButtonElement;
  readonly gear: HTMLButtonElement;
  private readonly letters: HTMLElement[] = [];
  private readonly stick: HTMLElement;
  private readonly star: HTMLElement;
  private readonly heading: HTMLElement;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private contact: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private last = -1;

  constructor(doc: Document, private readonly reducedMotion: () => boolean) {
    this.element = doc.createElement('div');
    this.element.className = 'bb-layer bb-title';
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-label', 'Slugger Sloth');

    this.heading = doc.createElement('h1');
    this.heading.className = 'bb-logo';
    this.heading.setAttribute('aria-label', 'Slugger Sloth');
    let index = 0;
    for (const word of WORDS) {
      const group = doc.createElement('span');
      group.className = 'bb-word';
      group.setAttribute('aria-hidden', 'true');
      for (const char of word) {
        const letter = doc.createElement('span');
        letter.className = `bb-letter bb-tone-${index % 3}`;
        letter.style.setProperty('--i', String(index));
        letter.textContent = char;
        group.append(letter);
        this.letters.push(letter);
        index += 1;
      }
      this.heading.append(group);
    }
    this.stick = doc.createElement('span');
    this.stick.className = 'bb-logo-stick';
    this.stick.setAttribute('aria-hidden', 'true');
    this.stick.innerHTML = STICK_SVG;
    this.star = doc.createElement('span');
    this.star.className = 'bb-logo-star';
    this.star.setAttribute('aria-hidden', 'true');
    this.star.innerHTML = sparkIcon() + sparkIcon() + sparkIcon();
    this.heading.append(this.stick, this.star);

    this.play = doc.createElement('button');
    this.play.type = 'button';
    this.play.className = 'bb-btn bb-play bb-play-title bb-focusable';
    this.play.setAttribute('aria-label', 'Play');
    this.play.innerHTML = `<span class="bb-play-ring" aria-hidden="true"></span>${playIcon()}`;

    this.gear = doc.createElement('button');
    this.gear.type = 'button';
    this.gear.className = 'bb-btn bb-round bb-gear bb-focusable';
    this.gear.setAttribute('aria-label', 'Settings');
    this.gear.innerHTML = gearIcon();

    const centre = doc.createElement('div');
    centre.className = 'bb-title-centre';
    centre.append(this.heading, this.play);
    this.element.append(centre, this.gear);
  }

  setRunning(on: boolean): void {
    if (on === this.running) return;
    this.running = on;
    this.clearTimers();
    if (on) this.schedule(1.4);
  }

  rows(): HTMLElement[][] {
    return [[this.gear], [this.play]];
  }

  dispose(): void {
    this.running = false;
    this.clearTimers();
  }

  private schedule(seconds: number): void {
    this.timer = setTimeout(() => this.bonk(), seconds * 1000);
  }

  private bonk(): void {
    this.timer = null;
    if (!this.running) return;
    if (!this.reducedMotion() && this.letters.length > 0) {
      let pick = Math.floor(Math.random() * this.letters.length);
      if (pick === this.last) pick = (pick + 1 + Math.floor(Math.random() * (this.letters.length - 1))) % this.letters.length;
      this.last = pick;
      const letter = this.letters[pick]!;
      const box = this.heading.getBoundingClientRect();
      const rect = letter.getBoundingClientRect();
      const x = rect.left - box.left + rect.width / 2;
      const y = rect.top - box.top;
      this.stick.style.setProperty('--x', `${x.toFixed(1)}px`);
      this.stick.style.setProperty('--y', `${y.toFixed(1)}px`);
      this.stick.style.setProperty('--side', pick % 2 === 0 ? '1' : '-1');
      this.star.style.setProperty('--x', `${x.toFixed(1)}px`);
      this.star.style.setProperty('--y', `${y.toFixed(1)}px`);
      restart(this.stick, 'is-swing');
      this.contact = setTimeout(() => {
        this.contact = null;
        restart(letter, 'is-bonk');
        restart(this.star, 'is-pop');
      }, CONTACT_MS);
    }
    this.schedule(BONK_EVERY_MIN + Math.random() * BONK_EVERY_SPREAD);
  }

  private clearTimers(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.contact) clearTimeout(this.contact);
    this.timer = null;
    this.contact = null;
  }
}

function restart(node: HTMLElement, className: string): void {
  node.classList.remove(className);
  void node.offsetWidth;
  node.classList.add(className);
}
