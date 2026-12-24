// Bridge between the extension's settings and the page script (codec-switch.js).
//
// The page script runs in the page's own JS world and cannot use the extension storage; this script
// runs in the extension's isolated world, reads the settings and hands them over as a DOM event
// carrying a JSON string. Only what this one page needs is handed over: the codec order and whether
// the extension is on for this site (never the list of your sites).
(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const CACHE = 'codecswitch.cfg';   // localStorage of the page: read synchronously on the next load
  const host = location.hostname;
  let last = null;                   // JSON string for this page ("null" = defaults)
  let used = false;                  // the page has asked about video codecs

  // the site in the tab: an embedded player follows the settings of the page around it
  const topHost = () => {
    if (window.top === window) return host;
    try {
      const a = location.ancestorOrigins;
      return new URL(a && a.length ? a[a.length - 1] : document.referrer).hostname;
    } catch (e) { return host; }
  };

  const settings = async () => {
    const local = await api.storage.local.get(['config', 'sync']);
    if (!local.sync) return local.config;
    try { return (await api.storage.sync.get('config')).config || local.config; } catch (e) { return local.config; }
  };

  // A copy is kept only on sites that actually ask about codecs, and only for non-default settings.
  const cache = () => {
    try {
      if (used && last && last !== 'null') localStorage.setItem(CACHE, last);
      else if (last === 'null') localStorage.removeItem(CACHE);
    } catch (e) { /* storage blocked: the event still delivers the settings */ }
  };
  const send = () => window.dispatchEvent(new CustomEvent('codecswitch:config', { detail: last }));

  const load = () => settings().then((c) => {
    if (c) {
      const hosts = [topHost(), host];
      const own = hosts.map((h) => c.sites && c.sites[h]).find(Boolean);
      const off = Array.isArray(c.off) && hosts.some((h) => c.off.includes(h));
      last = JSON.stringify({ video: (own || c).video, quality: c.quality, active: !off });
    } else {
      last = JSON.stringify(null);
    }
    cache();
    send();
  }).catch(() => {});

  // ---- "blocked" notice -------------------------------------------------------------------------
  const NAMES = { av1: 'AV1', vp9: 'VP9', h264: 'H.264' };
  const told = new Set();
  window.addEventListener('codecswitch:blocked', (ev) => {
    const name = NAMES[ev.detail];
    const root = document.body || document.documentElement;
    if (!name || told.has(name) || !root) return;
    told.add(name);
    const note = document.createElement('div');
    note.textContent = api.i18n.getMessage('blockedToast', [name]);
    note.dir = api.i18n.getMessage('@@bidi_dir') || 'ltr';
    note.setAttribute('style', 'position:fixed;z-index:2147483647;left:12px;bottom:12px;max-width:calc(100% - 24px);padding:8px 12px;' +
      'border-radius:8px;background:#202124;color:#fff;font:13px/1.4 system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.4);pointer-events:none');
    root.append(note);
    setTimeout(() => note.remove(), 8000);
  });

  // ---- the popup's list of videos ---------------------------------------------------------------
  window.addEventListener('codecswitch:media', (ev) => {
    let items;
    try { items = JSON.parse(ev.detail); } catch (e) { return; }
    if (Array.isArray(items) && items.length) {
      Promise.resolve(api.runtime.sendMessage({ type: 'codecswitch:media', items: items.slice(0, 4) })).catch(() => {});
    }
  });

  window.addEventListener('codecswitch:hello', () => { if (last !== null) send(); else load(); });
  window.addEventListener('codecswitch:used', () => { used = true; cache(); });
  api.storage.onChanged.addListener((changes) => { if (changes.config || changes.sync) load(); });
  api.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg) return;
    // the popup asks the top frame which site the tab shows, and every frame for its videos
    if (msg.type === 'codecswitch:host' && window.top === window) reply({ host });
    else if (msg.type === 'codecswitch:report') window.dispatchEvent(new Event('codecswitch:report'));
  });
  load();
})();
