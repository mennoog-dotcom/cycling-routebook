import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { cpSync } from 'node:fs';

const root = resolve(import.meta.dirname, 'src');
const out = resolve(import.meta.dirname, 'dist');

// Step one of the Vite move. The apps are still plain <script> files that share
// globals, so Vite cannot bundle them yet. Vite builds the landing page and the
// classic page (it minifies and hashes the classic CSS), and this plugin copies
// every other source file into dist untouched, at the same relative paths, so
// the classic scripts and the trip data keep working as before.
//
// v2 is copied entirely as-is, including its index.html: it is an installable
// PWA whose service worker caches fixed file names (./css/app.css, the manifest,
// icons), and Vite would rename those with hashes and break it. Moving v2 into
// Vite properly (vite-plugin-pwa) is a later step.
const handledByVite = [
  resolve(root, 'index.html'),
  resolve(root, 'classic/index.html'),
  resolve(root, 'classic/css'),
];
const copyStatic = () => ({
  name: 'copy-static-as-is',
  apply: 'build',
  closeBundle() {
    cpSync(root, out, {
      recursive: true,
      force: false, // never overwrite what Vite wrote
      filter: src => !handledByVite.includes(src),
    });
  },
});

export default defineConfig({
  root,
  base: './',
  plugins: [copyStatic()],
  build: {
    outDir: out,
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,   // MapLibre and the bundled 2026 GPX tracks are large
    rollupOptions: {
      input: {
        home: resolve(root, 'index.html'),
        classic: resolve(root, 'classic/index.html'),
      },
    },
  },
});
