import type { MonolithBridge } from '@monolith/shared';

/** True when running inside the Tauri webview. */
export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
// (`import.meta.env` is Vite's: under plain Node, where the unit tests run, there is none.)
export const isWeb = import.meta.env?.MODE === 'web';

let impl: MonolithBridge;
if (isTauri) {
  // bridge.tauri.ts is owned by the Rust/core agent; loaded eagerly so `bridge` is sync.
  const mod = await import('./bridge.tauri');
  impl = mod.createTauriBridge();
} else {
  const { createBrowserBridge } = await import('./bridge.browser');
  impl = createBrowserBridge(isWeb);
}

export const bridge: MonolithBridge = impl;
