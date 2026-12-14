import { fileURLToPath } from 'node:url';
import { build } from 'vite';

// Keep the pre-app Work request in its own small classic script. Vite's HTML
// bundler otherwise folds two module scripts into the main app entry.
await build({
  configFile: false,
  root: fileURLToPath(new URL('..', import.meta.url)),
  publicDir: false,
  resolve: {
    alias: {
      '@docket/shared': fileURLToPath(new URL('../../shared/src/index.ts', import.meta.url)),
    },
  },
  build: {
    outDir: 'public',
    emptyOutDir: false,
    sourcemap: false,
    lib: {
      entry: fileURLToPath(new URL('../src/workEarly.ts', import.meta.url)),
      name: 'DocketWorkEarly',
      formats: ['iife'],
      fileName: () => 'work-early.js',
    },
  },
});
