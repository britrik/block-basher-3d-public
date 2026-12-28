const SCALE_LIMIT = 1.02;

/**
 * Keeps the page at its true size. iPhones ignore user-scalable=no, so a pinch that starts on a
 * button could enlarge the page, and the play surface, which refuses pinches, then left no way back.
 */
export function preventZoom(win: Window): void {
  const doc = win.document;
  const root = doc.documentElement;
  const loose = (): boolean => (win.visualViewport?.scale ?? 1) > SCALE_LIMIT;
  const stop = (event: Event): void => {
    // Should the page be enlarged all the same, a pinch must be able to shrink it again.
    if (event.cancelable && !loose()) event.preventDefault();
  };
  // Safari's own pinch events; other browsers are held by touch-action in the style sheet.
  for (const type of ['gesturestart', 'gesturechange']) doc.addEventListener(type, stop, { passive: false });
  doc.addEventListener('touchmove', event => { if (event.touches.length > 1) stop(event); }, { passive: false });
  doc.addEventListener('dblclick', stop, { passive: false });

  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const natural = meta?.content ?? '';
  let timer = 0;
  const settle = (): void => {
    root.classList.toggle('zoomed', loose());
    if (!loose() || !meta || timer) return;
    // Restating the limits makes Safari lay the page out afresh at its true size.
    meta.content = `${natural}, minimum-scale=1`;
    timer = win.setTimeout(() => {
      meta.content = natural;
      timer = 0;
    }, 300);
  };
  win.visualViewport?.addEventListener('resize', settle);
  win.addEventListener('pageshow', settle);
}
