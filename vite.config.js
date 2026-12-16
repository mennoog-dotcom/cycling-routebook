import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { cpSync } from 'node:fs';
import { VitePWA } from 'vite-plugin-pwa';

const root = resolve(import.meta.dirname, 'src');
const out = resolve(import.meta.dirname, 'dist');

// Step one of the Vite move. The apps are still plain <script> files that share
// globals, so Vite cannot bundle them yet. Vite builds the landing page and the
// classic page (it minifies and hashes the classic CSS), and this plugin copies
// every other source file into dist untouched, at the same relative paths, so
// the classic scripts and the trip data keep working as before.
const handledByVite = [
  resolve(root, 'index.html'),
  resolve(root, 'classic/index.html'),
  resolve(root, 'classic/css'),
  resolve(root, 'v2'),
  resolve(root, 'public'),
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

// The files the v2 page needs, so its service worker precaches those and not
// the rest of the site: the entry chunk, everything it imports (also lazily,
// such as SheetJS) and their CSS.
const v2Files = new Set();
const collectV2Files = () => ({
  name: 'collect-v2-files',
  generateBundle(_, bundle) {
    const add = name => {
      const chunk = bundle[name];
      if (!chunk || v2Files.has(name)) return;
      v2Files.add(name);
      chunk.viteMetadata?.importedCss.forEach(css => v2Files.add(css));
      [...chunk.imports, ...chunk.dynamicImports].forEach(add);
    };
    Object.values(bundle).filter(c => c.isEntry && c.name === 'v2').forEach(c => add(c.fileName));
  },
});

// Generates the precache list for src/v2/sw.js and writes it to dist/v2/sw.js.
// The manifest and icons are plain files in src/public/v2, so their addresses
// never change and installed apps keep working.
const v2ServiceWorker = () => VitePWA({
  strategies: 'injectManifest',
  srcDir: 'v2',
  filename: 'sw.js',
  outDir: resolve(out, 'v2'),
  manifest: false,
  injectRegister: false,   // app.js registers it
  injectManifest: {
    rollupFormat: 'iife',
    globDirectory: out,
    globPatterns: ['v2/index.html', 'v2/manifest.webmanifest', 'v2/icons/*.png', 'assets/*.{js,css}'],
    maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
    // keep v2's own files; paths are relative to v2/sw.js
    manifestTransforms: [entries => ({
      manifest: entries
        .filter(e => e.url.startsWith('v2/') || v2Files.has(e.url))
        .map(e => ({ ...e, url: '../' + e.url })),
      warnings: [],
    })],
  },
});

export default defineConfig({
  root,
  base: './',
  plugins: [copyStatic(), collectV2Files(), v2ServiceWorker()],
  build: {
    outDir: out,
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,   // MapLibre and the bundled 2026 GPX tracks are large
    rollupOptions: {
      input: {
        home: resolve(root, 'index.html'),
        classic: resolve(root, 'classic/index.html'),
        v2: resolve(root, 'v2/index.html'),
      },
    },
  },
});
