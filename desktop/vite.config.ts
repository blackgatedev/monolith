import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const host = process.env.TAURI_DEV_HOST;

/**
 * The web app (`npm run build:webapp`, mode "webapp"): the browser build made installable on a
 * phone's home screen. This writes its service worker (webapp/sw.js) with the names of this
 * build's files in front, so the app starts without a connection and a new build replaces the
 * old one whole. The desktop and iOS builds do not use this mode and get no service worker.
 */
function webAppShell(): Plugin {
  return {
    name: 'monolith-webapp-shell',
    apply: 'build',
    // After the files are written: by then the bundle holds exactly what is on disk (Vite drops
    // the empty scripts of style-only chunks late).
    writeBundle(options, bundle) {
      const files = Object.keys(bundle).filter((f) => f !== 'index.html' && !f.endsWith('.map')).sort();
      const build = createHash('sha256').update(files.join('|')).digest('hex').slice(0, 12);
      const source = readFileSync(fileURLToPath(new URL('./webapp/sw.js', import.meta.url)), 'utf8');
      const head = [`const BUILD = ${JSON.stringify(build)};`, `const FILES = ${JSON.stringify(files)};`];
      writeFileSync(join(options.dir ?? 'dist-webapp', 'sw.js'), [...head, source].join('\n'));
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: mode === 'webapp' ? [react(), webAppShell()] : [react()],
  // The web app may be served from any folder of a site (a project page, for example).
  base: mode === 'webapp' ? './' : '/',
  clearScreen: false,
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@monolith/shared': fileURLToPath(new URL('../packages/shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    target: 'es2023',
    minify: 'esbuild',
    // The UI runs in WebView2 (Chromium) on Windows and WKWebView (WebKit) on macOS. With a named
    // CSS target esbuild writes both forms of user-select, backdrop-filter, mask… Vite's default
    // CSS minifier collapsed `backdrop-filter` + `-webkit-backdrop-filter` pairs to the prefixed
    // one alone, which Chromium ignores, so those blurs were missing from Windows release builds.
    cssMinify: 'esbuild',
    cssTarget: ['chrome120', 'safari17'],
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
    // Its own folder: `dist` is what the desktop and iOS apps bundle.
    outDir: mode === 'webapp' ? 'dist-webapp' : 'dist',
  },
}));
