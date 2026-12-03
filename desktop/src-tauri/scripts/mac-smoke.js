// QA walk-through for scripts/mac-smoke.sh. Injected into every webview by builds with the `qa`
// cargo feature when MONOLITH_QA_SCRIPT points here; release builds never load it.
//
// It drives a brand-new profile through first run the way a person would (offline profile, home, a
// page, search, settings, a desktop notification, the Discord panel) and writes "STEP <name>" lines
// to the trace log. The shell script takes a screenshot at each one. Checks that fail are logged as
// SMOKE-FAIL and fail the run.
(() => {
  if (window.__mnSmoke) return;
  window.__mnSmoke = true;
  const internals = window.__TAURI_INTERNALS__;
  const appOrigin = location.protocol === 'tauri:' || location.hostname === 'tauri.localhost';
  if (!internals || !appOrigin) return;
  let label = '?';
  try { label = internals.metadata.currentWebview.label; } catch { /* older runtime */ }

  const invoke = (cmd, args) => internals.invoke(cmd, args);
  const log = (m) => { try { void invoke('trace_log', { line: `[smoke:${label}] ${m}` }).catch(() => {}); } catch { /* ignore */ } };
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

  if (label !== 'main') return; // popup cards only report their errors

  const q = (s) => document.querySelector(s);
  const setValue = (el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const press = (key, code, mods = {}) => {
    const init = { key, code, bubbles: true, cancelable: true, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods };
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', init));
  };
  const css = (el, p) => (el ? getComputedStyle(el).getPropertyValue(p).trim() : '(missing)');
  const rect = (el) => { if (!el) return '(missing)'; const r = el.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`; };

  function environment() {
    const gl = document.createElement('canvas').getContext('webgl2');
    const sup = (p, v) => `${p}=${CSS.supports(p, v) ? 'y' : 'n'}`;
    log(`ua ${navigator.userAgent}`);
    log(`viewport ${innerWidth}x${innerHeight} dpr=${devicePixelRatio} webgl2=${gl ? 'yes' : 'NO'}`);
    log(`css ${[sup('user-select', 'none'), sup('-webkit-user-select', 'none'), sup('backdrop-filter', 'blur(2px)'), sup('-webkit-backdrop-filter', 'blur(2px)'), sup('field-sizing', 'content'), sup('scrollbar-width', 'thin'), sup('text-wrap', 'balance'), sup('content-visibility', 'auto')].join(' ')}`);
    if (!gl) fail('WebGL2 is not available (intro and banners need it)');
  }

  async function run() {
    environment();
    const platform = await invoke('app_platform').catch(() => '?');
    log(`platform ${platform}`);

    // 1. Intro (WebGL scene) while the store boots.
    await sleep(2500);
    log(`intro root=${!!q('.intro-root')} canvas=${rect(q('.intro-root canvas'))}`);
    step('intro');

    // 2. Sign-in screen → offline profile.
    const tab = await waitFor(() => [...document.querySelectorAll('.mn-auth__tab')].find((b) => /offline/i.test(b.textContent || '')), 60000, 'the sign-in screen');
    if (!tab) { step('done'); return; }
    await sleep(1800);
    step('auth');
    await sleep(1500);
    tab.click();
    const name = await waitFor(() => q('.mn-auth__form input[placeholder="Ada Lovelace"]'), 5000, 'the offline form');
    const user = q('.mn-auth__form input[placeholder="ada"]');
    if (name && user) { setValue(name, 'Ada Lovelace'); setValue(user, 'ada'); }
    await sleep(700);
    step('offline-form');
    await sleep(1500);
    await invoke('kv_set', { key: 'onboarding.tourSeen', value: true }).catch((e) => fail(`kv_set: ${e}`));
    q('.mn-auth__submit')?.click();

    // 3. The shell.
    const bar = await waitFor(() => q('.titlebar'), 30000, 'the app shell');
    if (!bar) { step('done'); return; }
    await sleep(3500);
    log(`titlebar ${rect(bar)} padding-left=${css(bar, 'padding-left')} winctl=${!!q('.winctl')} sidebar=${rect(q('.sidebar') || q('.sb-nav'))}`);
    log(`body user-select=${css(document.body, 'user-select') || css(document.body, '-webkit-user-select')} font=${css(document.body, 'font-family').slice(0, 60)}`);
    log(`html data-platform=${document.documentElement.dataset.platform || '(none)'}`);
    step('shell');
    await sleep(1500);

    // 4. A page in the editor.
    const row = q('.tree-node .sb-row');
    if (row) { row.click(); await waitFor(() => q('.ProseMirror'), 8000, 'the editor'); await sleep(1800); }
    else fail('no page in the sidebar tree');
    log(`editor ${rect(q('.ProseMirror'))}`);
    step('page');
    await sleep(1500);

    // 5. Universal search (the handler takes Ctrl or Cmd).
    press(' ', 'Space', { ctrlKey: true });
    const search = await waitFor(() => q('.us-root, .us, [class^="us-"]'), 5000, 'universal search');
    await sleep(1200);
    log(`search open=${!!search}`);
    step('search');
    await sleep(1500);
    press('Escape', 'Escape');
    await sleep(600);

    // 6. Settings.
    press(',', 'Comma', { metaKey: true });
    await sleep(2000);
    step('settings');
    await sleep(1500);
    press('Escape', 'Escape');
    await sleep(700);

    // 7. Desktop notification cards (frosted popups, bottom right, must not take focus).
    const focusBefore = document.hasFocus();
    for (const n of [
      { id: 'smoke-1', title: 'Ada’s Claude Code finished', body: 'Fix login loop → implemented, tests passing · 14m', agentLabel: 'Claude Code', accent: 'ai', actionLabel: 'Open page' },
      { id: 'smoke-2', title: 'Backup complete', body: 'All spaces backed up locally.', accent: 'success' },
    ]) {
      const r = await invoke('notify_show', { n, opts: { respectFocus: false } }).catch((e) => ({ error: String(e) }));
      log(`notify_show ${n.id} -> ${JSON.stringify(r)}`);
      await sleep(900);
    }
    await sleep(2500);
    const focus = await invoke('notify_focus_state').catch((e) => ({ error: String(e) }));
    log(`focus-state ${JSON.stringify(focus)} hasFocus before=${focusBefore} after=${document.hasFocus()}`);
    step('notify');
    await sleep(1500);
    await invoke('notify_dismiss_all').catch(() => {});

    // 8. Native bits that have no picture.
    log(`device-name ${await invoke('app_device_name').catch((e) => `ERR ${e}`)}`);
    log(`onedrive-roots ${JSON.stringify(await invoke('onedrive_roots').catch((e) => `ERR ${e}`))}`);
    log(`ai-tools ${JSON.stringify((await invoke('ai_tools_detect').catch(() => [])).map((t) => `${t.tool}:${t.detected ? 'found' : 'no'}`))}`);
    log(`gh-available ${await invoke('github_gh_available').catch((e) => `ERR ${e}`)}`);
    log(`autostart ${await invoke('app_autostart_get').catch((e) => `ERR ${e}`)} tray=${await invoke('app_tray_get').catch((e) => `ERR ${e}`)}`);
    const sec = await invoke('secrets_set', { key: 'smoke.test', value: 'ok' }).then(() => invoke('secrets_get', { key: 'smoke.test' })).catch((e) => `ERR ${e}`);
    log(`keychain round-trip ${sec}`);
    if (sec !== 'ok') fail(`keychain round-trip returned ${sec}`);
    await invoke('secrets_delete', { key: 'smoke.test' }).catch(() => {});

    // 9. The Discord panel: the real web app's sign-in page inside Monolith.
    const main = q('.main') || document.body;
    const r = main.getBoundingClientRect();
    const d = devicePixelRatio;
    const shown = await invoke('discord_show', { bounds: { x: r.left * d, y: (r.top + 40) * d, width: r.width * d, height: (r.height - 40) * d } }).then(() => 'ok').catch((e) => `ERR ${e}`);
    log(`discord_show ${shown}`);
    await sleep(9000);
    log(`discord status ${JSON.stringify(await invoke('discord_status').catch((e) => `ERR ${e}`))}`);
    step('discord');
    await sleep(1500);
    await invoke('discord_stop').catch(() => {});
    await sleep(800);

    step('done');
  }

  const start = () => void run().catch((e) => { fail(`script crashed: ${e && (e.stack || e.message || e)}`); step('done'); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
