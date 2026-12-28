import { SettingsStore } from './core/settings';
import { createGame, detectTouch, type Game } from './game';
import { preventZoom } from './ui/noZoom';
import { createUi } from './ui/ui';

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/** A sleepy sloth and a big reload button: never a blank page, and nothing to read. */
const FALLBACK = `
<div class="fallback" role="alert">
  <svg viewBox="0 0 200 200" width="220" height="220" aria-hidden="true">
    <circle cx="100" cy="100" r="96" fill="#FFD9A0"/>
    <circle cx="100" cy="108" r="70" fill="#8A6A4E"/>
    <path d="M66 52c10-14 22-18 34-16-6 6-8 12-6 18" fill="#5BBF4E"/>
    <ellipse cx="100" cy="114" rx="54" ry="44" fill="#F1E3C6"/>
    <ellipse cx="76" cy="106" rx="20" ry="13" fill="#4A3426" transform="rotate(-14 76 106)"/>
    <ellipse cx="124" cy="106" rx="20" ry="13" fill="#4A3426" transform="rotate(14 124 106)"/>
    <path d="M66 106q10 7 20 0M114 106q10 7 20 0" stroke="#F1E3C6" stroke-width="4" fill="none" stroke-linecap="round"/>
    <ellipse cx="100" cy="124" rx="9" ry="6" fill="#3A2A22"/>
    <path d="M80 138q20 16 40 0" stroke="#3A2A22" stroke-width="5" fill="none" stroke-linecap="round"/>
    <text x="146" y="58" font-size="22" font-family="sans-serif" fill="#2A6FDB" font-weight="bold">z</text>
    <text x="160" y="40" font-size="16" font-family="sans-serif" fill="#2A6FDB" font-weight="bold">z</text>
  </svg>
  <button type="button" class="fallback-reload" aria-label="Reload">
    <svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true">
      <path d="M38 24a14 14 0 1 1-4.1-9.9" stroke="#FFFFFF" stroke-width="5" fill="none" stroke-linecap="round"/>
      <path d="M36 6v10H26" stroke="#FFFFFF" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  </button>
</div>`;

function showFallback(app: HTMLElement): void {
  if (app.querySelector('.fallback')) return;
  app.innerHTML = FALLBACK;
  app.querySelector('.fallback-reload')?.addEventListener('click', () => window.location.reload());
}

function boot(): void {
  const app = document.querySelector<HTMLElement>('#app');
  const surface = document.querySelector<HTMLElement>('#surface');
  const ui = document.querySelector<HTMLElement>('#ui');
  if (!app || !surface || !ui) return;
  preventZoom(window);

  const settings = new SettingsStore(safeStorage(), prefersReducedMotion());
  const debug = new URLSearchParams(window.location.search).has('debug');
  let game: Game;
  try {
    game = createGame({
      surface,
      settings,
      isTouch: detectTouch(window),
      debug,
      onFatal: () => showFallback(app),
    });
  } catch (error) {
    console.warn('WebGL is not available', error);
    showFallback(app);
    return;
  }

  createUi(ui, surface, game, { storage: safeStorage() });
}

boot();
