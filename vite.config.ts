import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Stamps a unique build id into the service worker so each deploy triggers an update prompt. */
function stampServiceWorker(): Plugin {
  let outDir = 'dist/client';
  return {
    name: 'demigod-sw-build-id',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const file = resolve(outDir, 'sw.js');
      writeFileSync(file, readFileSync(file, 'utf8').replace('__BUILD_ID__', Date.now().toString(36)));
    },
  };
}

export default defineConfig({
  plugins: [react(), stampServiceWorker()],
  build: { outDir: 'dist/client', emptyOutDir: true, sourcemap: false },
  server: {
    port: 5173,
    // Dev: forward API calls to the DEMIGOD backend (npm run dev:server).
    proxy: { '/api': { target: 'http://localhost:8787', changeOrigin: false } },
  },
  preview: { proxy: { '/api': { target: 'http://localhost:8787' } } },
});
