// QA walk-through for scripts/ios-smoke.sh. Injected into the webview by builds with the `qa` cargo
// feature when MONOLITH_QA_SCRIPT points here; release builds never load it.
//
// It drives a brand-new profile through the phone interface the way a person would and writes
// "STEP <name>" lines to the trace log. The shell script takes a picture of the simulator at each
// one. Checks that fail are logged as SMOKE-FAIL and fail the run.
//
// Taps: the script cannot touch the screen itself, so it asks for a finger. "TAP <id> <x> <y>" in the
// log is picked up by the shell script, which clicks that point in the Simulator window: a real
// touch, with the real keyboard after it. Where the machine does not allow posting clicks, nothing
// arrives and the script falls back to dispatching the same pointer events itself (the layout is
// still exercised; the on-screen keyboard is then not, and the log says so).
(() => {
  if (window.__mnSmoke) return;
  window.__mnSmoke = true;
  // `window.__MN_SMOKE_LOCAL__` runs the same walk-through against the browser dev build (mock
  // bridge, phone-sized window), to try a change to this script without a Mac: no native checks, the
  // log lines collect in window.__smokeLog.
  const local = !!window.__MN_SMOKE_LOCAL__;
  const internals = window.__TAURI_INTERNALS__;
  const appOrigin = location.protocol === 'tauri:' || location.hostname === 'tauri.localhost';
  if (!local && (!internals || !appOrigin)) return;

  const invoke = local
    ? async (cmd, args) => {
      if (cmd === 'trace_log') (window.__smokeLog = window.__smokeLog || []).push(args.line);
      else if (cmd === 'kv_set') { for (let i = 0; i < 100 && !window.__mnDev; i++) await new Promise((r) => setTimeout(r, 100)); return window.__mnDev.bridge.kv.set(args.key, args.value); }
      return null;
    }
    : (cmd, args) => internals.invoke(cmd, args);
  const log = (m) => { try { void invoke('trace_log', { line: `[smoke] ${m}` }).catch(() => {}); } catch { /* ignore */ } };
  const fail = (m) => log(`SMOKE-FAIL ${m}`);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /**
   * Marks a picture, then holds still until the shell script has taken it: the script counts its
   * pictures in a file (window.__MN_SMOKE_ACK__, set by ios-smoke.sh) and this waits for the count
   * to reach this step. In the local mode the harness counts in window.__smokeShots instead. With
   * neither, it waits a fixed moment.
   */
  const ackFile = !local && typeof window.__MN_SMOKE_ACK__ === 'string' ? window.__MN_SMOKE_ACK__ : null;
  const taken = async () => (local ? Number(window.__smokeShots) : Number(await invoke('qa_file_head', { path: ackFile }).catch(() => '0'))) || 0;
  let steps = 0;
  let misses = 0;
  let ackLost = false;
  const step = async (name) => {
    steps += 1;
    log(`STEP ${name}`);
    if (name === 'done') return;
    if (ackLost || (local ? typeof window.__smokeShots !== 'number' : !ackFile)) { await sleep(1700); return; }
    // Longer than the shell script ever spends on one picture (two tries of 40 s).
    const end = Date.now() + 150000;
    for (;;) {
      await sleep(150);
      if (await taken() >= steps) { misses = 0; return; }
      if (Date.now() > end) {
        misses += 1;
        ackLost = misses >= 2;
        log(`note: no picture of "${name}" was confirmed in 150 s${ackLost ? '; going on without waiting for pictures' : ''}`);
        return;
      }
    }
  };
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
  /** <html> (looked up when used: it may not exist yet when this script is injected). */
  const html = () => document.documentElement;
  const marks = () => `data-ios=${html().dataset.ios ?? '(none)'} data-phone=${'phone' in html().dataset ? 'yes' : 'no'} data-touch=${'touch' in html().dataset ? 'yes' : 'no'} data-keyboard=${'keyboard' in html().dataset ? 'yes' : 'no'} data-editing=${'editing' in html().dataset ? 'yes' : 'no'}`;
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

  // ── taps ─────────────────────────────────────────────────────────────────
  let fingers = !local; // until a requested tap fails to arrive
  let tapSeq = 0;
  const synthetic = (el, x, y) => {
    const at = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', { ...at, buttons: 0 }));
    const now = document.elementFromPoint(x, y);
    (now && (now === el || el.contains(now) || now.contains(el)) ? el : now || el).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y }));
  };
  /** Tap a point (on `el` when given, else on whatever is there): a real finger when the machine has one to lend. */
  const tapAt = async (x, y, what, el) => {
    el = el || document.elementFromPoint(x, y) || document.body;
    if (fingers) {
      const id = ++tapSeq;
      let seen = false;
      const onDown = (e) => { if (e.isTrusted) seen = true; };
      window.addEventListener('pointerdown', onDown, true);
      // In screen points: the page may start below the status bar (see pageTop).
      log(`TAP ${id} ${Math.round(x)} ${Math.round(y + pageTop())} ${what || ''}`);
      // The first one also has to wake the click helper: give it longer.
      const end = Date.now() + (id === 1 ? 6000 : 3000);
      while (!seen && Date.now() < end) await sleep(60);
      window.removeEventListener('pointerdown', onDown, true);
      if (seen) { await sleep(350); return 'finger'; }
      fingers = false;
      log(`note: no touch arrived for "${what || 'tap'}": this machine does not post clicks into the simulator. Continuing with dispatched pointer events; the on-screen keyboard is not exercised.`);
    }
    synthetic(el, x, y);
    await sleep(120);
    return 'dispatched';
  };
  const tap = async (target, what) => {
    const el = typeof target === 'string' ? q(target) : target;
    if (!el) { fail(`nothing to tap: ${what || target}`); return null; }
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    await sleep(60);
    const r = el.getBoundingClientRect();
    return tapAt(r.left + r.width / 2, r.top + r.height / 2, what || (typeof target === 'string' ? target : el.className), el);
  };
  /** Tap beside an open sheet: on its scrim, above the sheet (the scrim's own middle is under the sheet). */
  const tapOutsideSheet = async () => {
    const sheets = qa('.mono-sheet');
    const top = sheets.length ? sheets[sheets.length - 1].getBoundingClientRect().top : innerHeight / 2;
    return tapAt(innerWidth / 2, Math.max(pageTopInset() + 8, top - 40), 'outside the sheet');
  };
  /** Where the page's own content may start: below the status bar when the page runs under it. */
  const pageTopInset = () => parseFloat(insets().split(' ')[0].split('=')[1]) || 0;
  /** A long press, always dispatched: iOS has no contextmenu event, the app makes its own from these. */
  const press = async (el, ms = 700) => {
    const r = el.getBoundingClientRect();
    const x = r.left + Math.min(r.width / 2, 90), y = r.top + r.height / 2;
    const at = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, pointerId: 9, pointerType: 'touch', isPrimary: true, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1 }));
    await sleep(ms);
    el.dispatchEvent(new PointerEvent('pointerup', { ...at, buttons: 0 }));
    const went = (document.elementFromPoint(x, y) || el).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y }));
    return went ? 'the lift also clicked' : 'the lift was swallowed';
  };
  /**
   * How far the page starts below the top of the screen. 0 when the page runs edge to edge; when the
   * system insets the webview instead, the page is shorter than the screen by the status bar and the
   * 34 pt home-indicator strip, and the rest of the difference is the top.
   */
  const pageTop = () => (screen.height - innerHeight > 40 ? screen.height - innerHeight - 34 : 0);

  let webglWorks = false;
  function environment() {
    const gl = document.createElement('canvas').getContext('webgl2');
    const sup = (p, v) => `${p}=${CSS.supports(p, v) ? 'y' : 'n'}`;
    log(`ua ${navigator.userAgent}`);
    log(`viewport ${innerWidth}x${innerHeight} dpr=${devicePixelRatio} screen=${screen.width}x${screen.height} touch=${navigator.maxTouchPoints} webgl2=${gl ? 'yes' : 'NO'} page starts ${pageTop()}px below the screen top`);
    log(`media hover=${matchMedia('(hover: hover)').matches} coarse=${matchMedia('(pointer: coarse)').matches} reduce-motion=${matchMedia('(prefers-reduced-motion: reduce)').matches}`);
    log(`safe area ${insets()}`);
    log(`css ${[sup('backdrop-filter', 'blur(2px)'), sup('-webkit-backdrop-filter', 'blur(2px)'), sup('height', '100dvh'), sup('field-sizing', 'content'), sup('overscroll-behavior', 'contain'), sup('text-wrap', 'balance'), sup('color', 'color-mix(in srgb, red 50%, blue)'), sup('selector(:has(a))', '')].join(' ')}`);
    log(`html ${marks()}`);
    if (!gl) fail('WebGL2 is not available (intro and banners need it)');
    const shader = gl && !gl.isContextLost() ? gl.createShader(gl.VERTEX_SHADER) : null;
    webglWorks = !!shader;
    if (!webglWorks) log('note: this machine has no usable WebGL (lost context): the intro and banner art fall back');
  }

  /** Native paths a phone build must answer: the store, the keychain, and the stand-ins for desktop-only parts. */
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
    for (const [cmd, expect] of [['app_launched_hidden', false], ['app_tray_get', false], ['app_autostart_get', false]]) {
      const v = await invoke(cmd).catch((e) => `error: ${e}`);
      if (v !== expect) fail(`${cmd} answered ${JSON.stringify(v)}`);
    }
    const shown = await invoke('notify_show', { n: { id: 'qa', title: 'x', body: 'y' }, opts: { respectFocus: false } }).catch((e) => `error: ${e}`);
    if (!shown || shown.shown !== false) fail(`notify_show answered ${JSON.stringify(shown)} (a phone has no popup windows)`);
    const mcp = await invoke('mcp_set_enabled', { enabled: true }).catch((e) => `error: ${e}`);
    if (mcp && (mcp.running || mcp.url)) fail(`the local MCP endpoint started on a phone: ${JSON.stringify(mcp)}`);
    const discord = await invoke('discord_status').then((v) => `answered ${JSON.stringify(v)}`, (e) => `refused: ${e}`);
    if (!discord.startsWith('refused')) fail(`discord_status ${discord}`);
    const backup = await invoke('backup_auto').catch((e) => `error: ${e}`);
    log(`native stand-ins ok; backup_auto → ${JSON.stringify(backup && backup.id ? { id: backup.id } : backup)}`);
  }

  async function run() {
    environment();
    if (!local) await nativeChecks();

    // 1. The intro while the store boots. It is checked, not photographed: it lasts a few seconds,
    //    and the first capture after a launch takes longer than that on a CI Mac, so its picture
    //    showed the screen after it. (A recording shows it: IOS_SMOKE_VIDEO=1 on your own Mac.)
    const intro = await waitFor(() => q('.mn-intro'), 8000, 'the intro');
    if (intro) log(`intro ${rect(intro)}`);

    // 2. Sign-in screen → offline profile.
    const tab = await waitFor(() => qa('.mn-auth__tab').find((b) => /offline/i.test(b.textContent || '')), 60000, 'the sign-in screen');
    if (!tab) { await step('done'); return; }
    await sleep(1500);
    log(`auth card ${rect(q('.mn-auth__card') || q('.mn-auth__form'))} top bar ${rect(q('.mn-auth__top'))} html ${marks()}`);
    await step('auth');
    await tap(tab, 'the Offline tab');
    const name = await waitFor(() => q('.mn-auth__form input[placeholder="Ada Lovelace"]'), 5000, 'the offline form');
    const user = q('.mn-auth__form input[placeholder="ada"]');
    if (name && user) { setValue(name, 'Ada Lovelace'); setValue(user, 'ada'); }
    await sleep(600);
    await step('offline-form');
    (document.activeElement && document.activeElement.blur && document.activeElement.blur());
    await invoke('kv_set', { key: 'onboarding.tourSeen', value: true }).catch((e) => fail(`kv_set: ${e}`));
    await tap('.mn-auth__submit', 'Continue offline');

    // 3. Home.
    // (Seeding the first space and painting Home takes 5 s on a healthy CI Mac, over 30 on a slow one.)
    const shell = await waitFor(() => q('.shell'), 120000, 'the app shell');
    if (!shell) { await step('done'); return; }
    await sleep(3200);
    log(`html ${marks()}`);
    log(`top bar ${rect(q('.titlebar'))} tab bar ${rect(q('.mtab'))} drawer ${rect(q('.sidebar'))} content ${rect(q('.content'))} viewport ${innerWidth}x${innerHeight} safe ${insets()}`);
    log(`body font=${css(document.body, 'font-family').slice(0, 60)} bg=${css(document.body, 'background-color')}`);
    if (!('phone' in html().dataset)) fail('the phone layout did not apply on an iPhone-sized screen');
    if (!local && pageTopInset() < 20) fail(`the page does not see the status bar inset (safe area ${insets()}): it would draw under the clock`);
    if (!q('.mtab')) fail('no tab bar');
    if (q('.winctl')) fail('window buttons are drawn on a phone');
    await step('home');
    q('.route .scroll')?.scrollTo(0, 460);
    await sleep(500);
    await step('home-scrolled');
    q('.route .scroll')?.scrollTo(0, 0);

    // 4. Drawer, and a page's menu by long press.
    await tap('.mtab-item:last-child', 'Browse');
    await waitFor(() => q('.sidebar.drawer[data-open]'), 4000, 'the drawer');
    await sleep(700);
    await step('drawer');
    const row = q('.drawer .tree-node .sb-row');
    if (row) {
      log(`long press on a page: ${await press(row)}`);
      const sheet = await waitFor(() => q('.mono-sheet'), 3000, 'the menu sheet after a long press');
      await sleep(600);
      if (sheet) { log(`menu sheet ${rect(sheet)} with ${qa('.mono-sheet .mono-menu-item').length} actions`); await step('page-menu'); }
      await tapOutsideSheet();
      await waitFor(() => !q('.mono-sheet-root'), 3000, 'the sheet to close');
      if (!q('.sidebar.drawer[data-open]')) fail('closing the sheet also closed the drawer (the tap went through)');
    } else fail('no page rows in the drawer');

    // 5. A page.
    await tap('.drawer .tree-node .sb-row .sb-row-title', 'the first page');
    const pm = await waitFor(() => q('.ProseMirror'), 15000, 'the page editor');
    await sleep(1500);
    if (q('.sidebar.drawer[data-open]')) fail('the drawer stayed open after opening a page');
    log(`page: title ${rect(q('.page-title'))} body ${rect(pm)} font-size=${css(pm, 'font-size')} top bar ${rect(q('.titlebar'))}`);
    await step('page');

    // 6. Writing: tap into the text. With a real finger the keyboard comes up and the bar rides on it.
    if (pm) {
      const para = pm.querySelector('p');
      const how = await tap(para, 'the first paragraph');
      if (how !== 'finger') { pm.focus(); const r = document.createRange(); r.selectNodeContents(para); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
      await sleep(1800);
      const vv = window.visualViewport;
      log(`editing (${how}): ${marks()} visual viewport ${Math.round(vv.width)}x${Math.round(vv.height)} offsetTop=${Math.round(vv.offsetTop)} innerHeight=${innerHeight} --kb=${css(html(), '--kb') || '(unset)'} --vvh=${css(html(), '--vvh') || '(unset)'} bar ${rect(q('.mn-touchbar'))} top bar ${rect(q('.titlebar'))} scrollY=${scrollY}`);
      if (!q('.mn-touchbar')) fail('the formatting bar did not appear while editing');
      await step('editing');
      const bold = q('.mn-tb-btn[aria-label="Bold"]');
      if (bold) { await tap(bold, 'Bold'); await sleep(300); log(`bold pressed: on=${bold.classList.contains('is-on')} focus still in the page=${!!document.activeElement?.closest?.('.ProseMirror')}`); await tap(bold, 'Bold'); }
      await tap('.mn-tb-btn[aria-label="Insert a block"]', 'Insert a block');
      const list = await waitFor(() => q('.mn-suggest'), 8000);
      await sleep(500);
      if (list) { log(`block menu ${rect(list)} (screen is ${innerWidth} wide)`); await step('block-menu'); }
      else {
        const sel = getSelection();
        fail(`the block menu did not open after "Insert a block": text before the caret "${(sel && sel.anchorNode && sel.anchorNode.textContent || '').slice(-24)}", focus in the page=${!!document.activeElement?.closest?.('.ProseMirror')}, document.hasFocus=${document.hasFocus()}, suggestion root in the page=${!!q('.mn-suggest-root')}`);
      }
      // take the "/" back out and leave the keyboard
      document.execCommand('delete');
      await tap('.mn-tb-btn[aria-label="Hide keyboard"]', 'Hide keyboard');
      await sleep(900);
      log(`after hiding the keyboard: ${marks()} tab bar ${rect(q('.mtab'))}`);
    }

    // 7. Search.
    await tap('.mtab-item:nth-child(2)', 'Search');
    const field = await waitFor(() => q('.us-inputwrap input'), 4000, 'search');
    await sleep(900);
    if (field) {
      log(`search panel ${rect(q('.us-panel'))} focused=${document.activeElement === field} ${marks()}`);
      setValue(field, 'plan');
      await sleep(1200);
      await step('search');
      await tap('.us-cancel', 'Cancel');
      await waitFor(() => !q('.us-root'), 3000, 'search to close');
    }

    // 8. New.
    await tap('.mtab-new', 'New');
    const gallery = await waitFor(() => q('.tg-panel'), 6000, 'the template gallery');
    await sleep(1200);
    if (gallery) {
      log(`gallery ${rect(gallery)} use button ${rect(q('.tg-use'))}`);
      await step('new');
      await tap('.tg-close', 'close the gallery');
      await waitFor(() => !q('.tg-root'), 3000, 'the gallery to close');
    }

    // 9. Settings (from the drawer's account menu, as a person gets there).
    await tap('.mtab-item:last-child', 'Browse');
    await waitFor(() => q('.sidebar.drawer[data-open]'), 4000, 'the drawer');
    await tap('.drawer .sb-user', 'the account row');
    const account = await waitFor(() => qa('.mono-sheet .mono-menu-item').find((b) => /settings/i.test(b.textContent || '')), 3000, 'the account menu');
    await sleep(500);
    if (account) {
      await step('account-menu');
      await tap(account, 'Settings');
      const settings = await waitFor(() => q('.settings-main'), 6000, 'settings');
      await sleep(1200);
      if (settings) {
        const tabs = qa('.settings-tab').map((b) => (b.textContent || '').trim());
        log(`settings sheet ${rect(q('.settings-modal'))} sections: ${tabs.join(', ')}`);
        for (const gone of ['AI & MCP', 'Shortcuts']) if (tabs.includes(gone)) fail(`settings offers "${gone}" on a phone`);
        await step('settings');
        // From a long section to the shortest one: the picture shows whether anything of the first is
        // left on screen below the second (WebKit once kept the old section's pixels there).
        const section = (re) => qa('.settings-tab').find((b) => re.test(b.textContent || ''));
        const appearance = section(/appearance/i);
        if (appearance) { await tap(appearance, 'Appearance'); await sleep(900); await step('settings-appearance'); }
        const about = section(/about/i);
        if (about) {
          await tap(about, 'About');
          await sleep(900);
          const main = q('.settings-main');
          log(`about: ${(q('.about')?.textContent || '').replace(/\s+/g, ' ').slice(0, 160)}`);
          log(`about panel: ${qa('.settings-main .settings-h').length} heading(s), scrolled ${main ? main.scrollTop : '?'} of ${main ? main.scrollHeight - main.clientHeight : '?'}`);
          if (qa('.settings-main .settings-h').length !== 1) fail('settings shows more than one section at once');
          await step('settings-about');
        }
        await tap('.settings-done', 'Done');
        await waitFor(() => !q('.settings-main'), 3000, 'settings to close');
      }
    }

    // 10. A database, then the inbox.
    await tap('.mtab-item:last-child', 'Browse');
    await waitFor(() => q('.sidebar.drawer[data-open]'), 4000, 'the drawer');
    const db = qa('.drawer .tree-node .sb-row .sb-row-title').find((e) => /tasks/i.test(e.textContent || ''));
    if (db) {
      await tap(db, 'the Tasks database');
      await waitFor(() => q('.db-view, .db-table, [class^="db-"]'), 10000, 'the database');
      await sleep(1800);
      await step('database');
      // The second view (a board): swapping one view for another of a different height.
      const second = qa('.db-tabs .db-tab')[1];
      if (second) {
        await tap(second, `the "${(second.textContent || '').trim()}" view`);
        await sleep(1500);
        log(`second view: ${(q('.db-tab.active')?.textContent || '').trim()} board=${!!q('.db-board, [class*="board"]')}`);
        await step('database-view-2');
      }
    }
    await tap('.mtab-item:nth-child(4)', 'Inbox');
    await sleep(1500);
    await step('inbox');

    log(`taps were ${fingers ? 'real touches posted into the simulator' : 'dispatched pointer events'}`);
    log('STEP done');
  }

  const start = () => { run().catch((e) => { fail(`script error: ${e && e.message ? e.message : e}`); log('STEP done'); }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
