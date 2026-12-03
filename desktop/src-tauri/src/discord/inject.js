/* Monolith ⇄ Discord bridge. Injected at document creation (main frame only) by discord/mod.rs.
 *
 * What it does, and nothing more:
 *  - applies the Monolith theme (one constructed stylesheet + the Geist font from bytes),
 *  - marks Discord's own server rail / channel sidebar / chat header with data attributes so the
 *    stylesheet can hide them in the Monolith layout (they stay rendered, just off screen),
 *  - reads what Discord already renders (server list, channels, DMs, header buttons, unread badges)
 *    and posts a compact snapshot to Monolith via chrome.webview.postMessage,
 *  - clicks Discord's own (hidden) elements when Monolith asks it to navigate or press a control,
 *  - adds a "Create Monolith task" hover button on messages (visible text, author, permalink only).
 *
 * It never reads tokens, storage or network traffic and never calls Discord's API.
 * The prelude (generated in Rust) defines CSS, FONT (base64 woff2) and CFG.
 */
const post = (m) => { try { if (window.chrome && window.chrome.webview) window.chrome.webview.postMessage(m); } catch (_) { /* not WebView2 */ } };
const ATTR_THEME = 'data-monolith-theme';
const ATTR_LAYOUT = 'data-mono-layout';
const ATTR_HIDE = 'data-mono-hide';
const ATTR_HEADER = 'data-mono-header';
const ATTR_SHOWHEADER = 'data-mono-showheader';
const ID_RE = /^\d{1,20}$/;
const cfg = Object.assign({ theme: true, layout: 'compact' }, CFG || {});
const st = {
  rail: null, side: null, header: null, headerButtons: [], loggedIn: false,
  hooksOkAt: 0, hooksLostAt: 0, compactOk: true, appSince: 0, showHeader: false, lastSnap: '', lastPath: '',
};

const clip = (s, n) => { s = (s == null ? '' : String(s)).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) : s; };
const text = (el) => (el ? el.textContent || '' : '');
const attr = (el, k) => (el ? el.getAttribute(k) || '' : '');
function setAttr(el, k, v) {
  if (!el) return;
  if (v === null) { if (el.hasAttribute(k)) el.removeAttribute(k); } else if (el.getAttribute(k) !== v) el.setAttribute(k, v);
}

// ── Theme ──────────────────────────────────────────────────────────────────
let sheet = null;
let styleEl = null;
function ensureSheet() {
  try {
    if (!sheet) { sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); }
    if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return;
  } catch (_) { /* fall back to a <style> element */ }
  try {
    if (!styleEl || !styleEl.isConnected) {
      styleEl = document.createElement('style');
      styleEl.textContent = CSS;
      (document.head || document.documentElement).appendChild(styleEl);
    }
  } catch (_) { /* document not ready yet */ }
}
function loadFont() {
  try {
    const bin = atob(FONT);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    const ff = new FontFace('Monolith Geist', buf.buffer, { weight: '100 900', style: 'normal', display: 'swap' });
    document.fonts.add(ff);
    ff.load().catch(() => {});
  } catch (_) { /* system fallback fonts apply */ }
}

function compactActive() {
  return cfg.layout === 'compact' && st.loggedIn && st.compactOk && !!st.side;
}
function applyAttrs() {
  const r = document.documentElement;
  if (!r) return;
  setAttr(r, ATTR_THEME, cfg.theme ? '' : null);
  setAttr(r, ATTR_LAYOUT, compactActive() ? 'compact' : null);
  setAttr(r, ATTR_SHOWHEADER, st.showHeader ? '' : null);
}

// ── Locating Discord's columns (geometry, not hashed class names) ───────────
/** Highest ancestor of `anchor` that is a narrow column next to a much wider sibling area. */
function column(anchor, maxW) {
  let best = null;
  for (let el = anchor; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    const p = el.parentElement;
    if (!p) break;
    const w = el.getBoundingClientRect().width;
    if (w > maxW) break;
    const pw = p.getBoundingClientRect().width;
    if (w > 0 && pw >= w + 300) best = el;
  }
  return best;
}
const inChat = (el) => !!(el && el.closest('[data-list-id="chat-messages"]'));
function guildItems() {
  return Array.from(document.querySelectorAll('[data-list-item-id^="guildsnav___"]'));
}
function sideAnchor() {
  const cands = document.querySelectorAll('[data-list-item-id^="channels___"], a[href^="/channels/@me/"], [data-list-item-id^="private-channels"]');
  for (const el of cands) {
    if (inChat(el)) continue;
    if (st.rail && st.rail !== st.side && st.rail.contains(el)) continue;
    return el;
  }
  return null;
}
function mark() {
  const g = guildItems();
  if (st.rail && (!st.rail.isConnected || (g[0] && !st.rail.contains(g[0])))) { st.rail.removeAttribute(ATTR_HIDE); st.rail = null; }
  if (!st.rail && g[0]) { st.rail = column(g[0], 140) || column(g[0], 420); if (st.rail) st.rail.setAttribute(ATTR_HIDE, 'rail'); }
  const a = sideAnchor();
  if (st.side && (!st.side.isConnected || (a && !st.side.contains(a)))) { if (st.side !== st.rail) st.side.removeAttribute(ATTR_HIDE); st.side = null; }
  if (!st.side && a) { st.side = column(a, 420); if (st.side) st.side.setAttribute(ATTR_HIDE, 'side'); }
  markHeader();
}
function markHeader() {
  if (st.header && !st.header.isConnected) st.header = null;
  if (st.header) return;
  for (const tb of document.querySelectorAll('[class*="toolbar_"]')) {
    if ((st.side && st.side.contains(tb)) || (st.rail && st.rail.contains(tb)) || inChat(tb)) continue;
    const r = tb.getBoundingClientRect();
    if (r.width === 0 || r.top > 160) continue;
    const h = tb.closest('section') || (tb.parentElement && tb.parentElement.parentElement);
    if (!h || h === document.body) continue;
    st.header = h;
    h.setAttribute(ATTR_HEADER, '');
    return;
  }
}

// ── Snapshot ───────────────────────────────────────────────────────────────
function route() {
  const m = location.pathname.match(/^\/channels\/(@me|\d{1,20})(?:\/(\d{1,20}))?/);
  return m ? { guild: m[1], channel: m[2] || null } : { guild: null, channel: null };
}
function badgeCount(scope) {
  if (!scope) return 0;
  const b = scope.querySelector('[class*="numberBadge"], [class*="mentionsBadge"], [class*="NumberBadge"]');
  const n = parseInt(text(b).replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? Math.min(n, 9999) : 0;
}
const img = (scope) => { const i = scope && scope.querySelector('img[src^="https://"]'); return i ? clip(i.src, 400) : null; };
function ariaName(label) {
  return label.replace(/^\s*(unread,?\s*)/i, '').replace(/^\s*\d+\s+mentions?,\s*/i, '').replace(/\s*\((text|voice|announcement|forum|stage|media|rules)?\s*channel\)\s*$/i, '').replace(/\s*\(thread\)\s*$/i, '').replace(/,\s*\d+\s+users?.*$/i, '');
}
function guilds() {
  const out = [];
  const seen = new Set();
  for (const el of guildItems()) {
    const id = attr(el, 'data-list-item-id').slice('guildsnav___'.length);
    if (!ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const item = el.closest('[class*="listItem"]') || (el.parentElement && el.parentElement.parentElement) || el;
    const label = attr(el, 'aria-label') || attr(el.querySelector('[aria-label]'), 'aria-label') || text(el);
    const pill = item.querySelector('[class*="pill"] [class*="item"], [class*="pill"] span');
    const ph = pill ? pill.getBoundingClientRect().height : 0;
    const mentions = badgeCount(item);
    const dm = !!el.querySelector('a[href^="/channels/@me/"]') || /^\/channels\/@me\//.test(attr(el.closest('a'), 'href'));
    out.push({ id, name: clip(ariaName(label), 100), icon: img(el), unread: mentions > 0 || (ph > 0 && ph <= 12), mentions, dm });
    if (out.length >= 200) break;
  }
  return out;
}
function dms() {
  const out = [];
  if (!st.side) return out;
  const seen = new Set();
  for (const a of st.side.querySelectorAll('a[href^="/channels/@me/"]')) {
    const id = attr(a, 'href').split('/')[3] || '';
    if (!ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const nameEl = a.querySelector('[class*="name_"], [class*="name__"]');
    const name = clip(text(nameEl) || ariaName(attr(a, 'aria-label')) || text(a), 100);
    const mentions = badgeCount(a.closest('li') || a);
    out.push({ id, name, icon: img(a), unread: mentions > 0, mentions });
    if (out.length >= 60) break;
  }
  return out;
}
function channelKind(label, link) {
  const l = label.toLowerCase();
  if (/\(voice channel\)/.test(l)) return 'voice';
  if (/\(stage channel\)/.test(l)) return 'stage';
  if (/\(forum channel\)/.test(l)) return 'forum';
  if (/\(media channel\)/.test(l)) return 'forum';
  if (/\(announcement channel\)/.test(l)) return 'announce';
  if (/\(thread\)/.test(l)) return 'thread';
  if (/\(rules channel\)/.test(l)) return 'text';
  if (link && link.querySelector('[class*="voice"]')) return 'voice';
  return 'text';
}
function channel(link, li, selected) {
  const id = attr(link, 'data-list-item-id').slice('channels___'.length);
  if (!ID_RE.test(id)) return null;
  const label = attr(link, 'aria-label');
  const nameEl = link.querySelector('[class*="name_"], [class*="name__"]');
  const name = clip(text(nameEl) || ariaName(label) || text(link), 100);
  const wrap = li || link;
  const cls = (wrap.querySelector('[class*="mode"]') || link).className || '';
  const mentions = badgeCount(wrap);
  const kind = channelKind(label, link);
  const voice = [];
  if (kind === 'voice' || kind === 'stage') {
    const seen = new Set();
    for (const u of wrap.querySelectorAll('[class*="voiceUser"]')) {
      if (u.querySelector('[class*="voiceUser"]')) continue; // outer wrapper; take the innermost
      const n = clip(text(u.querySelector('[class*="username"], [class*="userName"]')) || text(u), 60);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      voice.push({ name: n, avatar: img(u) });
      if (voice.length >= 25) break;
    }
  }
  return {
    id, name, kind, mentions, voice,
    unread: mentions > 0 || /^\s*unread/i.test(label) || /modeUnread/.test(String(cls)),
    muted: /modeMuted/.test(String(cls)),
    selected: id === selected,
  };
}
function categories(selected) {
  const cats = [];
  if (!st.side) return cats;
  const first = st.side.querySelector('[data-list-item-id^="channels___"]');
  const ul = first && first.closest('ul');
  if (!ul) return cats;
  let cur = { id: '', name: '', collapsed: false, channels: [] };
  let count = 0;
  for (const li of ul.children) {
    const link = li.querySelector('[data-list-item-id^="channels___"]');
    if (link) {
      const c = channel(link, li, selected);
      if (c && cur.channels.length < 200 && count < 500) { delete c.selected; cur.channels.push(c); count++; }
      // threads nested under a channel
      for (const t of li.querySelectorAll('[data-list-item-id^="channels___"]')) {
        if (t === link || count >= 500) continue;
        const tc = channel(t, null, selected);
        if (tc) { delete tc.selected; tc.kind = 'thread'; cur.channels.push(tc); count++; }
      }
      continue;
    }
    const head = li.querySelector('[aria-expanded]');
    if (head) {
      if (cur.channels.length || cur.name) cats.push(cur);
      const name = clip(text(head.querySelector('h2, h3, [class*="name"]')) || text(head), 100);
      const id = attr(head, 'data-list-item-id') || attr(li, 'data-dnd-name') || name;
      cur = { id: clip(id, 80), name, collapsed: attr(head, 'aria-expanded') === 'false', channels: [] };
      if (cats.length >= 80) break;
    }
  }
  if (cur.channels.length || cur.name) cats.push(cur);
  return cats;
}
function header() {
  const out = { name: '', topic: '', buttons: [], search: false };
  st.headerButtons = [];
  const h = st.header;
  if (h) {
    out.topic = clip(text(h.querySelector('[class*="topic"]')), 300);
    const tb = h.querySelector('[class*="toolbar_"]') || h;
    const btns = Array.from(tb.querySelectorAll('[role="button"][aria-label], button[aria-label]')).filter((b) => !b.parentElement.closest('[role="button"][aria-label], button[aria-label]'));
    btns.slice(0, 16).forEach((b, i) => {
      st.headerButtons.push(b);
      out.buttons.push({ index: i, label: clip(attr(b, 'aria-label'), 80), pressed: attr(b, 'aria-pressed') === 'true' || attr(b, 'aria-expanded') === 'true' });
    });
    out.search = !!searchBox();
  }
  // "Discord | #general | Server" / "(2) Discord | @friend"
  const parts = document.title.replace(/^\(\d+\)\s*|^•\s*/, '').split(' | ');
  out.name = clip(parts[1] || '', 100);
  return out;
}
function searchBox() {
  const h = st.header;
  return h ? h.querySelector('[class*="search"] [role="combobox"], [class*="search"] [contenteditable="true"], [class*="search"] input') : null;
}
function panels() {
  if (!st.side) return null;
  const secs = st.side.querySelectorAll('section');
  return secs.length ? secs[secs.length - 1] : null;
}
function panelButtons() {
  const p = panels();
  return p ? Array.from(p.querySelectorAll('button, [role="button"]')) : [];
}
const DISCONNECT_RE = /disconnect|trennen|déconnecter|desconectar|disconnetti|отключ|切断|연결 끊기|rozłącz|verbreken/i;
function me() {
  const p = panels();
  if (!p) return null;
  const sw = p.querySelectorAll('button[role="switch"], [role="switch"]');
  const avatar = p.querySelector('img[src*="/avatars/"], img[src*="/embed/avatars/"]');
  const nameEl = p.querySelector('[class*="nameTag"] [class*="title"], [class*="panelTitle"], [class*="nameTag"]');
  return {
    name: clip(text(nameEl), 60),
    avatar: avatar ? clip(avatar.src, 400) : null,
    muted: attr(sw[0], 'aria-checked') === 'true',
    deafened: attr(sw[1], 'aria-checked') === 'true',
  };
}
function voice() {
  const p = panels();
  if (!p) return null;
  const dc = panelButtons().find((b) => DISCONNECT_RE.test(attr(b, 'aria-label')));
  const link = p.querySelector('a[href^="/channels/"]');
  if (!dc && !link) return null;
  return { connected: true, label: clip(text(link) || 'Voice connected', 100), canDisconnect: !!dc };
}
function snapshot() {
  const r = route();
  const g = guilds();
  const cur = r.guild && r.guild !== '@me' ? g.find((x) => x.id === r.guild) : null;
  return {
    v: 1,
    loggedIn: st.loggedIn,
    hooks: st.compactOk,
    compact: compactActive(),
    path: clip(location.pathname, 200),
    guildId: r.guild,
    channelId: r.channel,
    guilds: g,
    dms: r.guild === '@me' ? dms() : [],
    guild: cur ? { id: cur.id, name: cur.name } : null,
    categories: r.guild && r.guild !== '@me' ? categories(r.channel) : [],
    header: header(),
    me: st.loggedIn ? me() : null,
    voice: st.loggedIn ? voice() : null,
  };
}

// ── Main loop (mutation-driven, throttled, diffed) ─────────────────────────
let timer = 0;
function schedule(ms) {
  if (timer) return;
  timer = setTimeout(() => { timer = 0; tick(); }, ms == null ? 500 : ms);
}
function tick() {
  try {
    ensureSheet();
    const now = Date.now();
    const inApp = /^\/channels\//.test(location.pathname);
    if (location.pathname !== st.lastPath) { st.lastPath = location.pathname; st.showHeader = false; }
    mark();
    const ok = !!(st.rail && st.side && guildItems().length);
    st.loggedIn = inApp && (ok || guildItems().length > 0 || !!document.querySelector('[data-list-id="chat-messages"]'));
    if (inApp && !st.appSince) st.appSince = now;
    if (!inApp) st.appSince = 0;
    if (ok) { st.hooksOkAt = now; st.hooksLostAt = 0; st.compactOk = true; } else if (inApp) {
      if (!st.hooksLostAt) st.hooksLostAt = now;
      // Never seen: give Discord 10 s to render after load. Lost after working: 4 s of grace.
      const grace = st.hooksOkAt ? 4000 : 10000;
      if (now - Math.max(st.hooksLostAt, st.appSince) > grace) st.compactOk = false;
    }
    applyAttrs();
    const s = snapshot();
    const j = JSON.stringify(s);
    if (j !== st.lastSnap) { st.lastSnap = j; post({ t: 'snap', s }); }
  } catch (_) { /* never break Discord */ }
}

// ── Commands from Monolith ─────────────────────────────────────────────────
function go(path) {
  history.pushState(history.state, '', path);
  window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
}
function nav(guild, ch) {
  if (guild === '@me') {
    if (ch) { const a = document.querySelector(`a[href="/channels/@me/${ch}"]`); if (a) { a.click(); return; } go(`/channels/@me/${ch}`); return; }
    const home = document.querySelector('[data-list-item-id="guildsnav___home"]');
    if (home) home.click(); else go('/channels/@me');
    return;
  }
  if (!ID_RE.test(guild)) return;
  if (ch && ID_RE.test(ch)) {
    const el = document.querySelector(`[data-list-item-id="channels___${ch}"]`) || document.querySelector(`a[href="/channels/${guild}/${ch}"]`);
    if (el) el.click(); else go(`/channels/${guild}/${ch}`);
    return;
  }
  const g = document.querySelector(`[data-list-item-id="guildsnav___${guild}"]`);
  if (g) g.click(); else go(`/channels/${guild}`);
}
function control(c) {
  const btns = panelButtons();
  const sw = panels() ? panels().querySelectorAll('button[role="switch"], [role="switch"]') : [];
  switch (c.name) {
    case 'header': {
      const b = st.headerButtons[c.index];
      if (b && clip(attr(b, 'aria-label'), 80) === c.label) b.click();
      break;
    }
    case 'search': {
      st.showHeader = !st.showHeader;
      applyAttrs();
      if (st.showHeader) setTimeout(() => { const s = searchBox(); if (s) { s.focus(); s.click(); } }, 60);
      break;
    }
    case 'mute': if (sw[0]) sw[0].click(); break;
    case 'deafen': if (sw[1]) sw[1].click(); break;
    case 'settings': { const b = btns[btns.length - 1]; if (b) b.click(); break; }
    case 'disconnect': { const b = btns.find((x) => DISCONNECT_RE.test(attr(x, 'aria-label'))); if (b) b.click(); break; }
    case 'category': {
      if (!st.side) break;
      for (const head of st.side.querySelectorAll('[aria-expanded]')) {
        const li = head.closest('li');
        const name = clip(text(head.querySelector('h2, h3, [class*="name"]')) || text(head), 100);
        const id = attr(head, 'data-list-item-id') || attr(li, 'data-dnd-name') || name;
        if (clip(id, 80) === c.id) { head.click(); break; }
      }
      break;
    }
    default: break;
  }
  schedule(120);
}
Object.defineProperty(window, '__monolithCmd', {
  configurable: false, enumerable: false, writable: false,
  value: (c) => {
    try {
      if (!c || typeof c !== 'object') return;
      if (c.t === 'config') { Object.assign(cfg, c.cfg || {}); applyAttrs(); st.lastSnap = ''; schedule(0); }
      else if (c.t === 'nav') nav(String(c.guild || ''), c.channel ? String(c.channel) : null);
      else if (c.t === 'control') control(c);
      else if (c.t === 'resync') { st.lastSnap = ''; schedule(0); }
    } catch (_) { /* ignore */ }
  },
});

// ── "Create Monolith task" hover button ────────────────────────────────────
let taskBtn = null;
let taskLi = null;
function taskButton() {
  if (taskBtn && taskBtn.isConnected) return taskBtn;
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('aria-label', 'Create Monolith task');
  b.title = 'Create Monolith task';
  b.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21.8 10A10 10 0 1 1 17 3.3"/><path d="m9 11 3 3L22 4"/></svg>';
  Object.assign(b.style, {
    position: 'fixed', zIndex: '2147483000', width: '30px', height: '30px', display: 'none', alignItems: 'center', justifyContent: 'center',
    border: '1px solid rgba(255,255,255,0.12)', borderRadius: '8px', background: 'rgba(20,20,20,0.82)', color: '#d4d4d4', cursor: 'pointer',
    backdropFilter: 'blur(18px) saturate(1.3)', boxShadow: '0 8px 24px -8px rgba(0,0,0,0.8)', padding: '0', transition: 'color 120ms, background 120ms, transform 120ms',
  });
  b.addEventListener('mouseenter', () => { b.style.color = '#fff'; b.style.background = 'rgba(36,36,36,0.92)'; });
  b.addEventListener('mouseleave', (e) => { b.style.color = '#d4d4d4'; b.style.background = 'rgba(20,20,20,0.82)'; if (!taskLi || !taskLi.contains(e.relatedTarget)) hideTask(); });
  b.addEventListener('mousedown', () => { b.style.transform = 'scale(0.97)'; });
  b.addEventListener('mouseup', () => { b.style.transform = ''; });
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); sendTask(); });
  document.body.appendChild(b);
  taskBtn = b;
  return b;
}
function hideTask() { if (taskBtn) taskBtn.style.display = 'none'; taskLi = null; }
function placeTask() {
  if (!taskLi || !taskLi.isConnected) { hideTask(); return; }
  const b = taskButton();
  const r = taskLi.getBoundingClientRect();
  const bar = taskLi.querySelector('[class*="buttonContainer"], [class*="hoverBar"], [role="group"][aria-label]');
  const br = bar ? bar.getBoundingClientRect() : null;
  let left; let top;
  if (br && br.width > 0) { left = br.left - 36; top = br.top + Math.max(0, (br.height - 30) / 2); } else { left = r.right - 150; top = r.top + 4; }
  if (top < 0 || top > window.innerHeight - 30) { hideTask(); return; }
  b.style.left = `${Math.round(left)}px`;
  b.style.top = `${Math.round(top)}px`;
  b.style.display = 'flex';
}
function sendTask() {
  const li = taskLi;
  if (!li) return;
  const m = (li.id || '').match(/^chat-messages-(\d{1,20})-(\d{1,20})$/);
  if (!m) return;
  const [, channelId, messageId] = m;
  const r = route();
  if (!r.guild) return;
  const content = document.getElementById(`message-content-${messageId}`) || li.querySelector('[id^="message-content-"]');
  let author = text(document.getElementById(`message-username-${messageId}`) || li.querySelector('[id^="message-username-"]'));
  for (let p = li.previousElementSibling; !author && p; p = p.previousElementSibling) {
    if (!/^chat-messages-/.test(p.id || '')) continue;
    author = text(p.querySelector('[id^="message-username-"]'));
  }
  const body = content ? (content.innerText || content.textContent || '') : '';
  post({
    t: 'task',
    text: body.trim().slice(0, 4000),
    author: clip(author, 100),
    url: `https://discord.com/channels/${r.guild}/${channelId}/${messageId}`,
  });
  const b = taskButton();
  b.style.color = '#4ade80';
  setTimeout(() => { if (taskBtn) taskBtn.style.color = '#d4d4d4'; }, 900);
}
let taskRaf = 0;
function onOver(e) {
  const t = e.target;
  if (!(t instanceof Element) || (taskBtn && taskBtn.contains(t))) return;
  const li = t.closest('li[id^="chat-messages-"]');
  if (!li) { if (taskLi && !(e.relatedTarget && taskBtn && taskBtn.contains(e.relatedTarget))) hideTask(); return; }
  taskLi = li;
  if (!taskRaf) taskRaf = requestAnimationFrame(() => { taskRaf = 0; placeTask(); });
}

// ── Boot ───────────────────────────────────────────────────────────────────
ensureSheet();
loadFont();
function start() {
  ensureSheet();
  applyAttrs();
  try {
    const mo = new MutationObserver(() => schedule());
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'aria-checked', 'aria-expanded', 'aria-selected', 'class', 'href'] });
  } catch (_) { /* polling below still works */ }
  // External links: tauri-plugin-opener's injected window-level click handler would swallow
  // target=_blank clicks (its IPC call is rejected for this remote page). Handle them first, at the
  // document, via window.open: Rust's new-window handler opens them in the system browser.
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = e.composedPath().find((n) => n instanceof Element && n.tagName === 'A');
    if (!a || !a.href) return;
    if (a.getAttribute('target') !== '_blank' && !e.ctrlKey && !e.shiftKey && !e.metaKey) return;
    let u;
    try { u = new URL(a.href); } catch (_) { return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
    e.preventDefault();
    window.open(u.href, '_blank', 'noopener');
  }, false);
  document.addEventListener('mouseover', onOver, true);
  document.addEventListener('scroll', () => { if (taskLi) { if (!taskRaf) taskRaf = requestAnimationFrame(() => { taskRaf = 0; placeTask(); }); } }, true);
  window.addEventListener('popstate', () => schedule(80));
  setInterval(tick, 3000);
  schedule(0);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
