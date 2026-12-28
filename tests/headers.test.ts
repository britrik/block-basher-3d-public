import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { headersFor } from '../scripts/headers.mjs';

const file = readFileSync('public/_headers', 'utf8');
const policy = (path: string): string => headersFor(file, path)['Content-Security-Policy']!;
const rule = (path: string, name: string): string | undefined => policy(path).split(';').map(part => part.trim()).find(part => part.startsWith(`${name} `));

describe('security headers', () => {
  it('lets nobody frame the game, and runs only its own scripts', () => {
    for (const path of ['/', '/index.html', '/assets/index.js']) {
      expect(rule(path, 'frame-ancestors')).toBe("frame-ancestors 'none'");
      expect(rule(path, 'script-src')).toBe("script-src 'self'");
      expect(headersFor(file, path)['X-Content-Type-Options']).toBe('nosniff');
    }
  });

  it('gives the making-of page one policy of its own: one embed, framed only by our sites', () => {
    expect(policy('/making-of/')).not.toContain(',');
    expect(rule('/making-of/', 'frame-src')).toBe('frame-src https://gamma.app');
    expect(rule('/making-of/', 'frame-ancestors')).toBe("frame-ancestors 'self' https://vibingfun.com https://www.vibingfun.com");
    expect(rule('/making-of/', 'script-src')).toBe("script-src 'self'");
  });

  it('keeps hashed files for good, and always checks for a new page', () => {
    expect(headersFor(file, '/assets/index.js')['Cache-Control']).toContain('immutable');
    expect(headersFor(file, '/')['Cache-Control']).toBe('no-cache');
  });
});
