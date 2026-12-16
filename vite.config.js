import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { VitePWA } from 'vite-plugin-pwa';

const root = resolve(import.meta.dirname, 'src');
const out = resolve(import.meta.dirname, 'dist');

// Three pages: the landing page and the two apps. src/ is the root, so the folders
// in it are the site's addresses. Files in public/ are copied
// to dist as they are, at the same paths: the v2 manifest and icons, and the
// redirect from the old /2027/ address.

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
  publicDir: resolve(import.meta.dirname, 'public'),
  plugins: [collectV2Files(), v2ServiceWorker()],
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
