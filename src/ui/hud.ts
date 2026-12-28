import type { PlayerState, TargetState } from '../sim/types';
import { gongIcon, pauseIcon } from './icons';
import { replay } from './settingsPanel';

const BEADS = 10;
const NUMBER_FROM = 5;

/**
 * The whole heads-up display: five gongs, a chain of beads on a stick, and a pause button.
 * No score, no timer, nothing that can go down in a way that feels like losing.
 */
export class Hud {
  readonly element: HTMLElement;
  readonly pauseButton: HTMLButtonElement;
  private readonly gongs: HTMLElement[] = [];
  private readonly gongRow: HTMLElement;
  private readonly meter: HTMLElement;
  private readonly beads: HTMLElement[] = [];
  private readonly count: HTMLElement;
  private readonly lit: boolean[] = [];
  private lastChain = 0;
  private shownBeads = 0;
  private heat = -1;
  private festival = false;

  constructor(doc: Document, onPause: () => void) {
    this.element = doc.createElement('div');
    this.element.className = 'bb-layer bb-hud';

    const corner = doc.createElement('div');
    corner.className = 'bb-hud-corner';
    this.gongRow = doc.createElement('div');
    this.gongRow.className = 'bb-gongs';
    this.gongRow.setAttribute('role', 'img');
    for (let i = 0; i < 5; i += 1) {
      const gong = doc.createElement('span');
      gong.className = 'bb-gong';
      gong.style.setProperty('--i', String(i));
      gong.innerHTML = gongIcon();
      this.gongs.push(gong);
      this.lit.push(false);
      this.gongRow.append(gong);
    }
    this.label();

    this.meter = doc.createElement('div');
    this.meter.className = 'bb-chain';
    this.meter.setAttribute('aria-hidden', 'true');
    const stick = doc.createElement('span');
    stick.className = 'bb-chain-stick';
    const beadRow = doc.createElement('span');
    beadRow.className = 'bb-beads';
    for (let i = 0; i < BEADS; i += 1) {
      const bead = doc.createElement('span');
      bead.className = 'bb-bead';
      bead.style.setProperty('--i', String(i));
      this.beads.push(bead);
      beadRow.append(bead);
    }
    this.count = doc.createElement('span');
    this.count.className = 'bb-chain-count';
    stick.append(beadRow);
    this.meter.append(stick, this.count);
    corner.append(this.gongRow, this.meter);

    this.pauseButton = doc.createElement('button');
    this.pauseButton.type = 'button';
    this.pauseButton.className = 'bb-btn bb-round bb-pausebtn';
    this.pauseButton.tabIndex = -1;
    this.pauseButton.setAttribute('aria-label', 'Pause');
    this.pauseButton.innerHTML = pauseIcon();
    // Never take focus: a focused pause button would turn the next Space into a pause.
    this.pauseButton.addEventListener('pointerdown', event => event.preventDefault());
    this.pauseButton.addEventListener('click', () => onPause());

    this.element.append(corner, this.pauseButton);
  }

  update(player: Readonly<PlayerState>, gongs: readonly TargetState[]): void {
    let changed = false;
    for (let i = 0; i < this.gongs.length; i += 1) {
      const on = gongs[i]?.lit ?? false;
      if (on === this.lit[i]) continue;
      this.lit[i] = on;
      changed = true;
      this.gongs[i]!.classList.toggle('is-lit', on);
      if (on) replay(this.gongs[i]!, 'is-ring');
    }
    if (changed) this.label();
    const festival = player.festival > 0;
    if (festival !== this.festival) {
      this.festival = festival;
      this.gongRow.classList.toggle('is-festival', festival);
    }

    const chain = player.chain;
    if (chain > this.lastChain) {
      const beads = Math.min(BEADS, chain);
      if (beads !== this.shownBeads) {
        for (let i = 0; i < BEADS; i += 1) this.beads[i]!.classList.toggle('is-on', i < beads);
        if (beads > this.shownBeads) replay(this.beads[beads - 1]!, 'is-new');
        this.shownBeads = beads;
      }
      this.meter.classList.add('is-live');
      replay(this.meter, 'is-jiggle');
      if (chain >= NUMBER_FROM) {
        this.count.textContent = String(chain);
        this.count.classList.add('is-on');
        replay(this.count, 'is-pop');
      } else {
        this.count.classList.remove('is-on');
      }
    } else if (chain === 0 && this.lastChain > 0) {
      // The chain window closed: fade quietly, keep the beads until they are invisible.
      this.meter.classList.remove('is-live');
      this.shownBeads = 0;
    }
    this.lastChain = chain;

    const heat = Math.round(player.chainHeat * 50) / 50;
    if (heat !== this.heat) {
      this.heat = heat;
      this.meter.style.setProperty('--heat', heat.toFixed(2));
    }
  }

  private label(): void {
    const count = this.lit.filter(Boolean).length;
    this.gongRow.setAttribute('aria-label', `Gongs ${count} of 5`);
  }
}
