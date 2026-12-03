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

  for (const level of ['error', 'warn']) {
    const original = console[level];
    console[level] = function () {
      try { log(`console.${level} ${[...arguments].map((a) => (a && a.message) || String(a)).join(' ').slice(0, 400)}`); } catch { /* ignore */ }
      return original.apply(this, arguments);
    };
  }

  if (label !== 'main') {
    // Popup cards report their errors, plus what the shell script's pointer probe makes them see.
    // Hover is mirrored by the native shell as a class on <html> (a card is never the key window).
    let seen = false;
    new MutationObserver(() => {
      if (seen || !document.documentElement.classList.contains('mn-hover')) return;
      seen = true;
      const close = document.querySelector('.mn-ncard__close');
      setTimeout(() => log(`card saw the pointer; close button opacity=${close ? getComputedStyle(close).opacity : '(none)'}`), 300);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    document.addEventListener('click', (e) => log(`card click on ${e.target && e.target.closest && e.target.closest('.mn-ncard__close') ? 'close' : 'body'}`), true);
    return;
  }

  // Watch the intro from the first moment: when it mounts, in which mode, and when it leaves.
  const started = performance.now();
  const intro = { seen: -1, gone: -1, mode: '', canvas: false };
  const introWatch = setInterval(() => {
    const el = document.querySelector('.mn-intro');
    const now = Math.round(performance.now() - started);
    if (el) {
      if (intro.seen < 0) intro.seen = now;
      intro.mode = el.dataset.mode || 'full';
      intro.canvas = intro.canvas || !!el.querySelector('canvas');
    } else if (intro.seen >= 0 && intro.gone < 0) {
      intro.gone = now;
      clearInterval(introWatch);
    }
  }, 40);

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

  let webglWorks = false;
  function environment() {
    const gl = document.createElement('canvas').getContext('webgl2');
    const sup = (p, v) => `${p}=${CSS.supports(p, v) ? 'y' : 'n'}`;
    log(`ua ${navigator.userAgent}`);
    log(`viewport ${innerWidth}x${innerHeight} dpr=${devicePixelRatio} webgl2=${gl ? 'yes' : 'NO'}`);
    log(`css ${[sup('user-select', 'none'), sup('-webkit-user-select', 'none'), sup('backdrop-filter', 'blur(2px)'), sup('-webkit-backdrop-filter', 'blur(2px)'), sup('field-sizing', 'content'), sup('scrollbar-width', 'thin'), sup('text-wrap', 'balance'), sup('content-visibility', 'auto')].join(' ')}`);
    if (!gl) fail('WebGL2 is not available (intro and banners need it)');
    // CI machines without a GPU hand out a context that is already lost: note it instead of failing on art.
    const shader = gl && !gl.isContextLost() ? gl.createShader(gl.VERTEX_SHADER) : null;
    webglWorks = !!shader;
    if (!webglWorks) log('note: this machine has no usable WebGL (lost context): the intro and banner art fall back');
  }

  async function run() {
    environment();
    const platform = await invoke('app_platform').catch(() => '?');
    log(`platform ${platform}`);

    // 1. Intro (WebGL scene) while the store boots: picture it about a second in.
    await waitFor(() => intro.seen >= 0, 8000, 'the intro');
    await sleep(1100);
    step('intro');

    // 2. Sign-in screen → offline profile.
    const tab = await waitFor(() => [...document.querySelectorAll('.mn-auth__tab')].find((b) => /offline/i.test(b.textContent || '')), 60000, 'the sign-in screen');
    if (!tab) { step('done'); return; }
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    log(`intro mounted at ${intro.seen} ms, left at ${intro.gone} ms, mode=${intro.mode || '(never seen)'} canvas=${intro.canvas} | system reduce-motion=${reduce} html[data-reduce-motion]=${document.documentElement.dataset.reduceMotion} | webgl usable=${webglWorks}`);
    // On a machine with a working GPU and full motion, the intro must be its WebGL scene.
    if (webglWorks && !reduce && intro.mode !== 'full') fail(`the intro did not run its WebGL scene (mode=${intro.mode}) although WebGL works and reduced motion is off`);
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
    log(`html data-mac-window=${document.documentElement.dataset.macWindow || '(none)'} sb-top=${rect(q('.sb-top'))}`);
    step('shell');
    await sleep(1500);

    // 4. A page in the editor.
    const row = q('.tree-node .sb-row');
    if (row) { row.click(); await waitFor(() => q('.ProseMirror'), 30000, 'the editor'); await sleep(1800); }
    else fail('no page in the sidebar tree');
    log(`editor ${rect(q('.ProseMirror'))}`);
    step('page');
    await sleep(1500);

    // 4b. The page menu's three exports, through the real UI (QA builds skip the save dialog). The
    // files are uploaded with the screenshots; the PDF shows how WebKit paginates the print layout.
    const menuItem = async (label) => {
      const el = await waitFor(() => [...document.querySelectorAll('.mono-menu-item')].find((b) => (b.textContent || '').trim().startsWith(label)), 4000, `the "${label}" menu item`);
      if (el) el.click();
      return !!el;
    };
    for (const kind of ['PDF', 'Word', 'Markdown']) {
      const button = q('button[aria-label="Page options"]');
      if (!button) { fail('no page options button'); break; }
      button.click();
      if (!(await menuItem('Export')) || !(await menuItem(kind))) { press('Escape', 'Escape'); continue; }
      await sleep(kind === 'PDF' ? 6000 : 3000);
      log(`export ${kind}: requested`);
    }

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
    // The shell script now probes the cards from outside (pointer, click, lock notifications).
    await sleep(16000);
    await invoke('notify_dismiss_all').catch(() => {});

    // 8a. Close to the menu bar: the window hides, the first-time notice pops up, and the page keeps
    // running (sync, notifications and MCP calls are answered from here while hidden).
    const closed = await invoke('plugin:window|close', { label: 'main' }).then(() => 'ok').catch((e) => `ERR ${e}`);
    await sleep(2500);
    const t0 = performance.now();
    await sleep(1000);
    const drift = Math.round(performance.now() - t0 - 1000);
    const hiddenShow = await invoke('notify_show', { n: { id: 'smoke-3', title: 'Maya mentioned you', body: 'While Monolith is closed to the menu bar', accent: 'default' }, opts: { respectFocus: false } }).catch((e) => ({ error: String(e) }));
    log(`close-to-menu-bar ${closed} document.hidden=${document.hidden} 1s timer late by ${drift} ms notify_show=${JSON.stringify(hiddenShow)}`);
    if (drift > 1500) fail(`timers are throttled while the window is hidden (a 1 s timer fired ${drift} ms late)`);
    await sleep(2500);
    step('closed-to-menu-bar');
    await sleep(1500);
    await invoke('notify_dismiss_all').catch(() => {});
    await invoke('win_show').catch((e) => fail(`win_show: ${e}`));
    await sleep(1500);
    // Back from the menu bar: the PDF export must work as before (the shell script compares the two files).
    const again = q('button[aria-label="Page options"]');
    if (again) {
      again.click();
      if ((await menuItem('Export')) && (await menuItem('PDF'))) { await sleep(6000); log('export PDF after reopening: requested'); }
      else press('Escape', 'Escape');
    }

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

    // 9. Export the open page as PDF with no dialog (QA command; the file is checked by the shell script).
    const pdf = await invoke('qa_print_pdf', { path: '/tmp/monolith-smoke.pdf' }).then((n) => `ok ${n} bytes`).catch((e) => `ERR ${e}`);
    const head = await invoke('qa_file_head', { path: '/tmp/monolith-smoke.pdf' }).catch((e) => `ERR ${e}`);
    log(`pdf export ${pdf} head=${JSON.stringify(head)}`);
    if (!String(head).startsWith('%PDF')) fail(`PDF export did not produce a PDF (${pdf})`);

    // 10. The Discord panel: the real web app's sign-in page inside Monolith, and the macOS backend
    // (page hook, script calls, input, file attach, gateway tap, notifications) as far as it goes
    // without an account.
    const cdp = (method, params = {}) => invoke('qa_discord_cdp', { method, params });
    const evalIn = async (expression) => {
      const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error('page script threw');
      return r.result ? r.result.value : undefined;
    };
    const check = async (name, fn) => {
      try { const v = await fn(); log(`discord ${name}: ${typeof v === 'string' ? v : JSON.stringify(v)}`); return v; }
      catch (e) { fail(`discord ${name}: ${e && (e.message || e)}`); return undefined; }
    };
    const notes = [];
    try {
      const handler = internals.transformCallback((e) => notes.push(e.payload));
      await invoke('plugin:event|listen', { event: 'discord://notification', target: { kind: 'Any' }, handler });
    } catch (e) { log(`could not listen for discord notifications: ${e}`); }

    const main = q('.main') || document.body;
    const r = main.getBoundingClientRect();
    const d = devicePixelRatio;
    const shown = await invoke('discord_show', { bounds: { x: r.left * d, y: (r.top + 40) * d, width: r.width * d, height: (r.height - 40) * d } }).then(() => 'ok').catch((e) => `ERR ${e}`);
    log(`discord_show ${shown}`);
    // The sign-in page is up once the hook has reported the /login route.
    let status = null;
    for (const end = Date.now() + 40000; Date.now() < end; await sleep(500)) {
      status = await invoke('discord_status').catch(() => null);
      if (status && status.needsLogin) break;
    }
    log(`discord status ${JSON.stringify(status)}`);
    if (!status || !status.needsLogin) fail('the Discord page never reported its sign-in route (page hook → Rust)');
    await sleep(3000);
    step('discord');

    if (platform === 'macos' && status && status.created) {
      await check('page', () => evalIn("[typeof window.__mnl, typeof window.Notification, String(document.hidden), String(document.hasFocus()), location.pathname, navigator.userAgent].join(' | ')"));
      await check('email field', async () => {
        const has = await evalIn("(()=>{const e=document.querySelector('input[name=\"email\"]');if(!e)return false;e.focus();return document.activeElement===e})()");
        if (!has) throw new Error('no email field to type in');
        await cdp('Input.insertText', { text: 'smoke@example.com' });
        const typed = await evalIn("document.querySelector('input[name=\"email\"]').value");
        if (typed !== 'smoke@example.com') throw new Error(`typed text reads back as ${JSON.stringify(typed)}`);
        // The key plan actions.rs uses to clear a field: select all, then backspace.
        for (const ev of [
          { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] },
          { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 },
          { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8, modifiers: 0, commands: ['deleteBackward'] },
          { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8, modifiers: 0 },
        ]) await cdp('Input.dispatchKeyEvent', ev);
        const cleared = await evalIn("document.querySelector('input[name=\"email\"]').value");
        if (cleared !== '') throw new Error(`select-all + backspace left ${JSON.stringify(cleared)}`);
        return 'typed, read back, cleared';
      });
      await check('pointer', async () => {
        await evalIn("(()=>{const d=document.createElement('div');d.id='__qa_pad';d.style.cssText='position:fixed;left:0;top:0;width:40px;height:40px;z-index:2147483647';window.__qaEvents=[];for(const t of ['pointerover','mouseover','pointermove','mousemove','pointerdown','mousedown','pointerup','mouseup','click','contextmenu'])d.addEventListener(t,(e)=>window.__qaEvents.push(t+':'+e.button));document.body.appendChild(d);return true})()");
        for (const [type, button] of [['mouseMoved', 'left'], ['mousePressed', 'left'], ['mouseReleased', 'left'], ['mousePressed', 'right'], ['mouseReleased', 'right']]) {
          await cdp('Input.dispatchMouseEvent', { type, x: 20, y: 20, button, buttons: 1, clickCount: 1 });
        }
        const seen = await evalIn("(()=>{const v=window.__qaEvents.join(' ');document.getElementById('__qa_pad').remove();return v})()");
        for (const want of ['mouseover:0', 'mousemove:0', 'mousedown:0', 'mouseup:0', 'click:0', 'mousedown:2', 'contextmenu:2']) {
          if (!String(seen).includes(want)) throw new Error(`missing ${want} in ${seen}`);
        }
        return seen;
      });
      await check('file attach', async () => {
        await evalIn("(()=>{const i=document.createElement('input');i.type='file';i.id='__qa_file';i.multiple=true;i.style.display='none';i.addEventListener('change',()=>{window.__qaChanged=true});document.body.appendChild(i);return true})()");
        const obj = await cdp('Runtime.evaluate', { expression: "document.getElementById('__qa_file')", returnByValue: false });
        const objectId = obj.result && obj.result.objectId;
        if (!objectId) throw new Error('no object handle for the file input');
        await cdp('DOM.setFileInputFiles', { files: ['/tmp/monolith-smoke.pdf'], objectId });
        await cdp('Runtime.releaseObject', { objectId });
        const got = await evalIn("(()=>{const i=document.getElementById('__qa_file');const v=[...i.files].map((f)=>f.name+':'+f.size+':'+f.type).join(',')+' changed='+!!window.__qaChanged;i.remove();return v})()");
        if (!/monolith-smoke\.pdf:[1-9]\d*:application\/pdf changed=true/.test(String(got))) throw new Error(`file input holds ${got}`);
        return got;
      });
      await check('gateway tap', async () => {
        // Any connection to the gateway gets a hello frame, signed in or not. The Rust observer logs its opcode.
        // Written without a path on purpose, the way an app may build it: the hook must still recognise it.
        await evalIn("(()=>{window.__qaWs=new WebSocket('wss://gateway.discord.gg?encoding=json&v=9&compress=zlib-stream');window.__qaWs.binaryType='arraybuffer';window.__qaFrames=0;window.__qaWs.addEventListener('message',()=>{window.__qaFrames++});return true})()");
        await sleep(5000);
        const frames = await evalIn("(()=>{const n=window.__qaFrames;try{window.__qaWs.close()}catch(_){}return n})()");
        if (!frames) throw new Error('the page received no gateway frame (network?)');
        return `page saw ${frames} frame(s); the observer line is checked in the log`;
      });
      await check('notification', async () => {
        await evalIn("(()=>{window.__qaNote=new Notification('Smoke test',{body:'From the Discord page',icon:'https://cdn.discordapp.com/embed/avatars/0.png'});window.__qaNote.onclick=()=>{window.__qaClicked=true};return Notification.permission})()");
        await sleep(1200);
        const n = notes[notes.length - 1];
        if (!n || n.title !== 'Smoke test') throw new Error(`no discord://notification event (${JSON.stringify(notes)})`);
        await invoke('discord_notification_clicked', { id: n.id });
        await sleep(600);
        const clicked = await evalIn('!!window.__qaClicked');
        if (!clicked) throw new Error('the click never reached the page notification');
        return `event ${JSON.stringify(n)}; click delivered`;
      });
    }
    await sleep(800);
    await invoke('discord_stop').catch(() => {});
    await sleep(800);

    step('done');
  }

  const start = () => void run().catch((e) => { fail(`script crashed: ${e && (e.stack || e.message || e)}`); step('done'); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
