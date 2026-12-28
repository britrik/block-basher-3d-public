import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    // three alone is larger than the default warning; the whole game loads at once by design.
    chunkSizeWarningLimit: 1200,
  },
  test: {
    environment: 'node',
  },
});
