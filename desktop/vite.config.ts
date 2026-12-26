import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { frontierPreview } from './frontierPreview.ts';
import pkg from './package.json' with { type: 'json' };

const host = process.env.TAURI_DEV_HOST;
const webBase = process.env.MONOLITH_WEB_BASE || '/';

export default defineConfig(({ mode, command }) => ({
  base: mode === 'web' ? webBase : '/',
  plugins: [react(), frontierPreview(), ...(mode === 'web' && command === 'build' ? [{
    name: 'monolith-offline',
    enforce: 'post' as const,
    generateBundle(_options, bundle) {
      const urls = ['', 'favicon.svg', 'brand/star.png', 'brand/star-256.png', ...Object.keys(bundle).filter((file) => file.startsWith('web-assets/')).sort()].map((file) => webBase + file);
      const version = createHash('sha256').update(JSON.stringify(urls)).digest('hex').slice(0, 16);
      this.emitFile({
        type: 'asset',
        fileName: 'offline.js',
        source: `
const base = ${JSON.stringify(webBase)};
const cachePrefix = 'monolith-shell:' + base + ':';
const cacheName = cachePrefix + '${version}';
const files = new Set(${JSON.stringify(urls)});
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll([...files])));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    self.clients.claim(),
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith(cachePrefix) && key !== cacheName).map((key) => caches.delete(key)))),
  ]));
});
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search || !files.has(url.pathname)) return;
  event.respondWith(caches.open(cacheName).then(async (cache) => (await cache.match(url.pathname)) ?? fetch(request)));
});
self.addEventListener('notificationclick', (event) => {
  const detail = event.notification.data;
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(async (clients) => {
    const client = clients.find((item) => new URL(item.url).pathname.startsWith(base));
    if (client) {
      await client.focus();
      client.postMessage({ type: 'monolith-notification', detail });
    } else {
      const page = detail?.target?.pageId;
      await self.clients.openWindow(base + (page ? '#page/' + encodeURIComponent(page) : '#inbox'));
    }
  }));
});`,
      });
    },
  }] : [])],
  define: {
    __MONOLITH_VERSION__: JSON.stringify(pkg.version),
    ...(mode === 'web' ? { 'import.meta.env.VITE_GOOGLE_CLIENT_SECRET': 'undefined' } : {}),
  },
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
    assetsDir: mode === 'web' ? 'web-assets' : 'assets',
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
  },
}));
