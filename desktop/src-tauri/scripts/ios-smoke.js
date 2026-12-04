// QA walk-through for scripts/ios-smoke.sh. Injected into the webview by builds with the `qa` cargo
// feature when MONOLITH_QA_SCRIPT points here; release builds never load it.
//
// It drives a brand-new profile through the phone interface the way a person would and writes
// "STEP <name>" lines to the trace log. The shell script takes a picture of the simulator at each
// one. Checks that fail are logged as SMOKE-FAIL and fail the run.
(() => {
  if (window.__mnSmoke) return;
  window.__mnSmoke = true;
  const internals = window.__TAURI_INTERNALS__;
  const appOrigin = location.protocol === 'tauri:' || location.hostname === 'tauri.localhost';
  if (!internals || !appOrigin) return;

  const invoke = (cmd, args) => internals.invoke(cmd, args);
  const log = (m) => { try { void invoke('trace_log', { line: `[smoke] ${m}` }).catch(() => {}); } catch { /* ignore */ } };
  const fail = (m) => log(`SMOKE-FAIL ${m}`);
  const step = (name) => log(`STEP ${name}`);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms, what) => {
    const end = Date.now() + ms;
    for (;;) {
      let v = null;
      try { v = fn(); } catch { v = null; }
      if (v) return v;
      if (Date.now() > end) { if (what) fail(`timed out waiting for ${what}`); return null; }
      await sleep(100);
    }
  };

  window.addEventListener('error', (e) => log(`JS-ERROR ${e.message} @ ${String(e.filename).split('/').pop()}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    log(`JS-REJECTION ${String((r && (r.message || r)) || 'unknown').slice(0, 300)}`);
  });
  for (const level of ['error', 'warn']) {
    const original = console[level];
    console[level] = function () {
      try { log(`console.${level} ${[...arguments].map((a) => (a && a.message) || String(a)).join(' ').slice(0, 400)}`); } catch { /* ignore */ }
      return original.apply(this, arguments);
    };
  }

  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];
  const setValue = (el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const css = (el, p) => (el ? getComputedStyle(el).getPropertyValue(p).trim() : '(missing)');
  const rect = (el) => { if (!el) return '(missing)'; const r = el.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`; };
  const root = document.documentElement;
  /** The safe-area insets as CSS sees them (the notch and the home indicator). */
  const insets = () => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);visibility:hidden';
    document.body.appendChild(probe);
    const s = getComputedStyle(probe);
    const v = `top=${s.paddingTop} right=${s.paddingRight} bottom=${s.paddingBottom} left=${s.paddingLeft}`;
    probe.remove();
    return v;
  };
  /** A tap as the page sees one from a finger: pointer events of type "touch", then the click. */
  const tap = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', { ...at, buttons: 0 }));
    el.click();
    return true;
  };

  let webglWorks = false;
  function environment() {
    const gl = document.createElement('canvas').getContext('webgl2');
    const sup = (p, v) => `${p}=${CSS.supports(p, v) ? 'y' : 'n'}`;
    log(`ua ${navigator.userAgent}`);
    log(`viewport ${innerWidth}x${innerHeight} dpr=${devicePixelRatio} screen=${screen.width}x${screen.height} touch=${navigator.maxTouchPoints} webgl2=${gl ? 'yes' : 'NO'}`);
    log(`media hover=${matchMedia('(hover: hover)').matches} coarse=${matchMedia('(pointer: coarse)').matches} standalone=${matchMedia('(display-mode: standalone)').matches}`);
    log(`safe area ${insets()}`);
    log(`css ${[sup('backdrop-filter', 'blur(2px)'), sup('-webkit-backdrop-filter', 'blur(2px)'), sup('height', '100dvh'), sup('field-sizing', 'content'), sup('overscroll-behavior', 'contain'), sup('text-wrap', 'balance'), sup('color', 'color-mix(in srgb, red 50%, blue)')].join(' ')}`);
    log(`html data-ios=${root.dataset.ios || '(none)'} data-phone=${root.dataset.phone || '(none)'} data-touch=${root.dataset.touch || '(none)'}`);
    if (!gl) fail('WebGL2 is not available (intro and banners need it)');
    const shader = gl && !gl.isContextLost() ? gl.createShader(gl.VERTEX_SHADER) : null;
    webglWorks = !!shader;
    if (!webglWorks) log('note: this machine has no usable WebGL (lost context): the intro and banner art fall back');
  }

  /** Native paths a phone build must answer: the store, the keychain, the asset protocol, search. */
  async function nativeChecks() {
    const platform = await invoke('app_platform').catch((e) => `error: ${e}`);
    log(`platform ${platform}`);
    if (platform !== 'ios') fail(`app_platform says "${platform}", expected "ios"`);
    log(`device name "${await invoke('app_device_name').catch((e) => `error: ${e}`)}"`);
    try {
      await invoke('kv_set', { key: 'qa.probe', value: { n: 7 } });
      const v = await invoke('kv_get', { key: 'qa.probe' });
      if (!v || v.n !== 7) fail(`kv round trip returned ${JSON.stringify(v)}`); else log('kv round trip ok');
    } catch (e) { fail(`kv: ${e}`); }
    try {
      await invoke('secrets_set', { key: 'qa.secret', value: 'spark' });
      const v = await invoke('secrets_get', { key: 'qa.secret' });
      await invoke('secrets_delete', { key: 'qa.secret' });
      const gone = await invoke('secrets_get', { key: 'qa.secret' });
      if (v !== 'spark' || gone !== null) fail(`keychain round trip: got ${JSON.stringify(v)}, after delete ${JSON.stringify(gone)}`); else log('keychain round trip ok');
    } catch (e) { fail(`keychain: ${e}`); }
    for (const [cmd, args, expect] of [
      ['app_launched_hidden', undefined, false],
      ['app_tray_get', undefined, false],
      ['app_autostart_get', undefined, false],
    ]) {
      const v = await invoke(cmd, args).catch((e) => `error: ${e}`);
      if (v !== expect) fail(`${cmd} answered ${JSON.stringify(v)}`);
    }
    const shown = await invoke('notify_show', { n: { id: 'qa', title: 'x', body: 'y' }, opts: { respectFocus: false } }).catch((e) => `error: ${e}`);
    log(`notify_show → ${JSON.stringify(shown)}`);
    const mcp = await invoke('mcp_set_enabled', { enabled: true }).catch((e) => `error: ${e}`);
    log(`mcp_set_enabled(true) → ${JSON.stringify(mcp)}`);
    if (mcp && mcp.running) fail('the local MCP endpoint started on a phone');
    const discord = await invoke('discord_status').then((v) => `answered ${JSON.stringify(v)}`, (e) => `refused: ${e}`);
    log(`discord_status ${discord}`);
  }

  async function run() {
    environment();
    await nativeChecks();

    // 1. The intro while the store boots.
    await waitFor(() => q('.mn-intro'), 8000, 'the intro');
    await sleep(1100);
    step('intro');

    // 2. Sign-in screen → offline profile.
    const tab = await waitFor(() => qa('.mn-auth__tab').find((b) => /offline/i.test(b.textContent || '')), 60000, 'the sign-in screen');
    if (!tab) { step('done'); return; }
    await sleep(1800);
    log(`auth card ${rect(q('.mn-auth__card') || q('.mn-auth__form'))} top bar ${rect(q('.mn-auth__top'))}`);
    step('auth');
    await sleep(1200);
    tap(tab);
    const name = await waitFor(() => q('.mn-auth__form input[placeholder="Ada Lovelace"]'), 5000, 'the offline form');
    const user = q('.mn-auth__form input[placeholder="ada"]');
    if (name && user) { setValue(name, 'Ada Lovelace'); setValue(user, 'ada'); }
    await sleep(700);
    step('offline-form');
    await sleep(1200);
    await invoke('kv_set', { key: 'onboarding.tourSeen', value: true }).catch((e) => fail(`kv_set: ${e}`));
    tap(q('.mn-auth__submit'));

    // 3. Home.
    const shell = await waitFor(() => q('.shell'), 30000, 'the app shell');
    if (!shell) { step('done'); return; }
    await sleep(3500);
    log(`html data-ios=${root.dataset.ios || '(none)'} data-phone=${root.dataset.phone || '(none)'} data-touch=${root.dataset.touch || '(none)'}`);
    log(`top bar ${rect(q('.titlebar'))} bottom bar ${rect(q('.mtab'))} sidebar ${rect(q('.sidebar'))} content ${rect(q('.content'))}`);
    log(`body font=${css(document.body, 'font-family').slice(0, 60)} bg=${css(document.body, 'background-color')}`);
    step('home');

    await sleep(600);
    step('done');
  }

  const start = () => { run().catch((e) => { fail(`script error: ${e && e.message ? e.message : e}`); step('done'); }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
