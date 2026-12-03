// macOS only. Runs in the official Discord web app before any of its own code (WKWebView user
// script, main frame). WebView2 lets Monolith watch and drive the app from outside through the
// DevTools protocol; WKWebView has no such thing, so this file does the same two jobs from inside
// the page and reports to Rust in the protocol's own vocabulary (see discord/mac.rs):
//
//   observe  incoming frames of the gateway socket, the bodies of the few REST GETs listed in
//            routes.rs, navigations, and the app's desktop notifications. Nothing on the request
//            side is read: no headers, no outgoing frames, no storage.
//   act      pointer / keyboard / text input and file attachment for actions.rs, as DOM events and
//            editing commands on the app's own elements.
//
// Unlike the Windows path this is visible to the page: WebSocket, fetch and XMLHttpRequest are
// wrapped, and the input events are synthetic.
(() => {
  'use strict';
  if (window.top !== window || window.__mnl) return;
  if (!/(^|\.)discord\.com$/.test(location.hostname)) return; // not on captcha / challenge pages
  const native = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.monolith;
  if (!native) return;
  // One message = the event name, a newline, the params as JSON (Rust splits at the first newline,
  // so large gateway frames are not parsed twice).
  const post = (name, params) => {
    try { native.postMessage(name + '\n' + JSON.stringify(params)); } catch (_) { /* webview going away */ }
  };

  // ── Navigation (Page.frameNavigated / Page.navigatedWithinDocument) ──────
  post('Page.frameNavigated', { frame: { url: location.href } });
  const routed = () => post('Page.navigatedWithinDocument', { frameId: 'main', url: location.href });
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name];
    history[name] = function () {
      const result = original.apply(this, arguments);
      routed();
      return result;
    };
  }
  addEventListener('popstate', routed);
  addEventListener('hashchange', routed);

  // ── A foreground tab (Emulation.setFocusEmulationEnabled, lifecycle "active") ─
  // The app lives offscreen, or in a window that is closed to the menu bar. It must keep behaving
  // like the tab the user is looking at, as it does on Windows.
  try {
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => 'visible' });
    Document.prototype.hasFocus = function () { return true; };
    const swallow = (e) => { if (e.target === window || e.target === document) e.stopImmediatePropagation(); };
    document.addEventListener('visibilitychange', swallow, true);
    window.addEventListener('blur', swallow, true);
  } catch (_) { /* keep going without it */ }

  // ── Gateway socket, server → client only (Network.webSocket*) ────────────
  // Tested against the socket's own `url` (parsed and normalized by the browser, like the URL the
  // DevTools protocol reports), not the string the app passed in: the app may build it without a path.
  const GATEWAY = /^wss:\/\/gateway[a-z0-9-]*\.discord\.gg(?:[:\/?#]|$)/i;
  const base64 = (buffer) => {
    const bytes = new Uint8Array(buffer);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  let socketCount = 0;
  const tap = (socket, url) => {
    const requestId = 'ws' + ++socketCount;
    post('Network.webSocketCreated', { requestId, url });
    // Blob frames are read asynchronously; the chain keeps every frame in arrival order, which the
    // stream decompressor in codec.rs depends on.
    let chain = Promise.resolve();
    const frame = (opcode, payloadData) => post('Network.webSocketFrameReceived', { requestId, response: { opcode, payloadData } });
    socket.addEventListener('message', (e) => {
      const data = e.data;
      if (typeof data === 'string') chain = chain.then(() => frame(1, data));
      else if (data instanceof ArrayBuffer) { const text = base64(data); chain = chain.then(() => frame(2, text)); }
      else if (data && typeof data.arrayBuffer === 'function') chain = chain.then(() => data.arrayBuffer()).then((b) => frame(2, base64(b))).catch(() => {});
    });
    socket.addEventListener('close', () => { chain = chain.then(() => post('Network.webSocketClosed', { requestId })); });
  };
  const NativeSocket = window.WebSocket;
  window.WebSocket = new Proxy(NativeSocket, {
    construct(target, args, newTarget) {
      const socket = Reflect.construct(target, args, newTarget);
      try { const url = String(socket.url || args[0]); if (GATEWAY.test(url)) tap(socket, url); } catch (_) { /* never break the app */ }
      return socket;
    },
  });

  // ── Bodies of the REST GETs in routes.rs (Network.responseReceived → getResponseBody) ─
  const API = /^https:\/\/(?:ptb\.|canary\.)?discord\.com\/api\/v\d+\/(?:channels\/\d+(?:\/messages(?:\/search|\/pins)?|\/pins)?|guilds\/\d+\/messages\/search|users\/(?:\d+\/profile|@me))\/?(?:[?#]|$)/;
  const bodies = new Map();
  let requestCount = 0;
  const observed = (url, status, type, text) => {
    if (typeof text !== 'string' || text.length > 16 * 1024 * 1024) return;
    const requestId = 'r' + ++requestCount;
    if (bodies.size >= 64) bodies.delete(bodies.keys().next().value);
    bodies.set(requestId, text);
    post('Network.responseReceived', { requestId, type, response: { url, status } });
    post('Network.loadingFinished', { requestId });
  };
  const absolute = (u) => { try { return new URL(u, location.href).href; } catch (_) { return ''; } };

  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    const response = nativeFetch.apply(this, arguments);
    try {
      const method = String((init && init.method) || (input && typeof input === 'object' && input.method) || 'GET').toUpperCase();
      const url = absolute(typeof input === 'string' ? input : (input && input.url) || String(input));
      if (method === 'GET' && API.test(url)) {
        response.then((r) => { if (r.ok) r.clone().text().then((t) => observed(url, r.status, 'Fetch', t)).catch(() => {}); }).catch(() => {});
      }
    } catch (_) { /* never break the app */ }
    return response;
  };

  const xhr = XMLHttpRequest.prototype;
  const nativeOpen = xhr.open;
  const nativeSend = xhr.send;
  const opened = new WeakMap();
  xhr.open = function (method, url) {
    try { opened.set(this, { method: String(method).toUpperCase(), url: absolute(url) }); } catch (_) { /* ignore */ }
    return nativeOpen.apply(this, arguments);
  };
  xhr.send = function () {
    try {
      const o = opened.get(this);
      if (o && o.method === 'GET' && API.test(o.url)) {
        this.addEventListener('load', () => {
          try {
            if (this.status < 200 || this.status >= 300) return;
            const kind = this.responseType;
            const text = kind === '' || kind === 'text' ? this.responseText : kind === 'json' ? JSON.stringify(this.response) : null;
            if (text !== null) observed(o.url, this.status, 'XHR', text);
          } catch (_) { /* ignore */ }
        });
      }
    } catch (_) { /* never break the app */ }
    return nativeSend.apply(this, arguments);
  };

  // ── Desktop notifications → Monolith popups ──────────────────────────────
  // WKWebView has no Notification API. This stand-in lets the app decide what notifies (the user's
  // Discord settings), as WebView2's NotificationReceived does on Windows.
  const notices = new Map();
  let noticeCount = 0;
  // Ids are unique across page loads: a popup of the previous load may still be on screen.
  const noticeRun = Math.random().toString(36).slice(2, 8).replace(/[^a-z0-9]/g, '') || 'x';
  const emit = (target, type) => {
    try {
      const e = new Event(type);
      target.dispatchEvent(e);
      const handler = target['on' + type];
      if (typeof handler === 'function') handler.call(target, e);
    } catch (_) { /* ignore */ }
  };
  class MonolithNotification extends EventTarget {
    constructor(title, options) {
      super();
      const o = options || {};
      this.title = String(title);
      this.body = String(o.body || '');
      this.tag = String(o.tag || '');
      this.icon = String(o.icon || '');
      this.data = o.data === undefined ? null : o.data;
      this.silent = !!o.silent;
      this.onclick = this.onclose = this.onshow = this.onerror = null;
      this.__id = 'n' + noticeRun + ++noticeCount;
      if (notices.size >= 32) notices.delete(notices.keys().next().value);
      notices.set(this.__id, this);
      post('Monolith.notification', { id: this.__id, title: this.title, body: this.body, icon: this.icon });
      setTimeout(() => emit(this, 'show'), 0);
    }
    // The notice stays known after the app closes it (apps do that after a few seconds): the Monolith
    // popup can outlive it, and a click there must still reach `onclick`.
    close() { if (!this.__closed) { this.__closed = true; emit(this, 'close'); } }
    static get permission() { return 'granted'; }
    static get maxActions() { return 0; }
    static requestPermission(callback) {
      if (typeof callback === 'function') callback('granted');
      return Promise.resolve('granted');
    }
  }
  try {
    Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: MonolithNotification });
  } catch (_) { /* the app falls back to no desktop notifications */ }

  // ── Input (Input.dispatchMouseEvent / dispatchKeyEvent / insertText) ─────
  let hovered = null;
  let pressed = null;
  const pointer = (x, y, button, buttons, extra) => Object.assign({
    bubbles: true, cancelable: true, composed: true, view: window,
    clientX: x, clientY: y, screenX: x, screenY: y, button, buttons,
    pointerId: 1, pointerType: 'mouse', isPrimary: true,
  }, extra || {});
  const fire = (el, type, init) => {
    const Ctor = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
    return el.dispatchEvent(new Ctor(type, init));
  };
  const mouse = (type, x, y, button) => {
    const el = document.elementFromPoint(x, y);
    if (!el) return false;
    const right = button === 'right';
    if (type === 'mouseMoved') {
      if (hovered !== el) {
        if (hovered && hovered.isConnected) {
          fire(hovered, 'pointerout', pointer(x, y, 0, 0, { relatedTarget: el }));
          fire(hovered, 'mouseout', pointer(x, y, 0, 0, { relatedTarget: el }));
        }
        fire(el, 'pointerover', pointer(x, y, 0, 0, { relatedTarget: hovered }));
        fire(el, 'mouseover', pointer(x, y, 0, 0, { relatedTarget: hovered }));
        hovered = el;
      }
      fire(el, 'pointermove', pointer(x, y, 0, 0));
      fire(el, 'mousemove', pointer(x, y, 0, 0));
      return true;
    }
    if (type === 'mousePressed') {
      pressed = el;
      fire(el, 'pointerdown', pointer(x, y, right ? 2 : 0, right ? 2 : 1, { detail: 1 }));
      fire(el, 'mousedown', pointer(x, y, right ? 2 : 0, right ? 2 : 1, { detail: 1 }));
      return true;
    }
    if (type === 'mouseReleased') {
      fire(el, 'pointerup', pointer(x, y, right ? 2 : 0, 0, { detail: 1 }));
      fire(el, 'mouseup', pointer(x, y, right ? 2 : 0, 0, { detail: 1 }));
      if (right) fire(el, 'contextmenu', pointer(x, y, 2, 0));
      else if (pressed && (pressed === el || pressed.contains(el) || el.contains(pressed))) fire(el, 'click', pointer(x, y, 0, 0, { detail: 1 }));
      pressed = null;
      return true;
    }
    return false;
  };

  // CDP modifier bits: Alt 1, Ctrl 2, Meta 4, Shift 8.
  const key = (p) => {
    const target = document.activeElement || document.body;
    const mods = p.modifiers || 0;
    const code = p.windowsVirtualKeyCode || 0;
    const init = {
      key: p.key, code: p.code, bubbles: true, cancelable: true, composed: true, view: window,
      altKey: !!(mods & 1), ctrlKey: !!(mods & 2), metaKey: !!(mods & 4), shiftKey: !!(mods & 8),
    };
    const make = (type) => {
      const e = new KeyboardEvent(type, init);
      try {
        Object.defineProperty(e, 'keyCode', { get: () => code });
        Object.defineProperty(e, 'which', { get: () => code });
      } catch (_) { /* read-only in this engine: key and code still say it */ }
      return e;
    };
    if (p.type === 'keyUp') { target.dispatchEvent(make('keyup')); return true; }
    if (!target.dispatchEvent(make('keydown'))) return true; // the app handled it (send, close…)
    // What the browser itself does for a real key press when the app lets it through.
    const command = (p.commands || [])[0];
    if (command === 'selectAll') document.execCommand('selectAll');
    else if (command === 'deleteBackward') document.execCommand('delete');
    else if (p.key === 'Enter') document.execCommand(init.shiftKey ? 'insertLineBreak' : 'insertParagraph');
    return true;
  };

  const text = (value) => document.execCommand('insertText', false, String(value));

  // ── Page objects by handle, and files (Runtime objectId / DOM.setFileInputFiles) ─
  const handles = new Map();
  let handleCount = 0;
  const hold = (object) => {
    const id = 'o' + ++handleCount;
    if (handles.size >= 16) handles.delete(handles.keys().next().value);
    handles.set(id, object);
    return id;
  };
  let staged = [];
  let current = null;
  const files = {
    begin(name, type) { current = { name: String(name), type: String(type || ''), parts: [] }; return true; },
    chunk(b64) {
      if (!current) return false;
      const s = atob(b64);
      const bytes = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
      current.parts.push(bytes);
      return true;
    },
    end() {
      if (!current) return false;
      staged.push(new File(current.parts, current.name, { type: current.type }));
      current = null;
      return true;
    },
    commit(id) {
      const input = handles.get(id);
      const list = staged;
      staged = [];
      current = null;
      if (!input || !list.length) return false;
      const transfer = new DataTransfer();
      for (const f of list) transfer.items.add(f);
      input.files = transfer.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    },
    reset() { staged = []; current = null; return true; },
  };

  Object.defineProperty(window, '__mnl', {
    value: Object.freeze({
      mouse, key, text, hold, files,
      release: (id) => handles.delete(id),
      body: (id) => { const b = bodies.get(id); bodies.delete(id); return b === undefined ? null : b; },
      clicked: (id) => {
        const n = notices.get(id);
        if (!n) return false;
        notices.delete(id);
        emit(n, 'click');
        return true;
      },
    }),
  });
})();
