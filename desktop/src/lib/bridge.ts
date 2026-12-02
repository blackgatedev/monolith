import type { MonolithBridge } from '@monolith/shared';
import { initMock } from './bridge.mock';

/** True when running inside the Tauri webview. */
export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

let impl: MonolithBridge;
if (isTauri) {
  // bridge.tauri.ts is owned by the Rust/core agent; loaded eagerly so `bridge` is sync.
  const mod = await import('./bridge.tauri');
  impl = mod.createTauriBridge();
} else {
  impl = initMock();
}

export const bridge: MonolithBridge = impl;
