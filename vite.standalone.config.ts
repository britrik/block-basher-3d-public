import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

function inlineStandalone(): Plugin {
  return {
    name: 'inline-standalone',
    apply: 'build',
    closeBundle() {
      const outDir = resolve('dist-standalone');
      const indexPath = resolve(outDir, 'index.html');
      let html = readFileSync(indexPath, 'utf8');
      const asset = (url: string): string => readFileSync(resolve(outDir, url), 'utf8');
      const escapeScript = (source: string): string => source.replace(/<\/script/gi, '<\\/script');

      html = html.replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_match, url: string) => (
        `<style>${asset(url)}</style>`
      ));
      html = html.replace(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g, (_match, url: string) => (
        `<script type="module">${escapeScript(asset(url))}</script>`
      ));
      // A file:// build must not try to fetch the normal build's manifest or icons.
      html = html.replace(/\s*<link rel="(?:manifest|icon|apple-touch-icon)"[^>]*>/g, '');
      writeFileSync(indexPath, html);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [inlineStandalone()],
  build: {
    target: 'es2022',
    outDir: 'dist-standalone',
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 1200,
  },
});
