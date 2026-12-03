import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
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
  },
});
