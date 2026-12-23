// Bridge between the extension's settings and the page script (codec-switch.js).
//
// The page script runs in the page's own JS world and cannot use the extension storage; this script
// runs in the extension's isolated world, reads the settings and hands them over as a DOM event
// carrying a JSON string. Only what this one page needs is handed over: the codec order and whether
// the extension is on for this site (never the list of sites you switched off).
(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const CACHE = 'codecswitch.cfg';   // localStorage of the page: read synchronously on the next load
  const host = location.hostname;
  let last = null;                   // JSON string for this page ("null" = defaults)
  let used = false;                  // the page has asked about video codecs

  // A copy is kept only on sites that actually ask about codecs, and only for non-default settings.
  const cache = () => {
    try {
      if (used && last && last !== 'null') localStorage.setItem(CACHE, last);
      else if (last === 'null') localStorage.removeItem(CACHE);
    } catch (e) { /* storage blocked: the event still delivers the settings */ }
  };
  const send = () => window.dispatchEvent(new CustomEvent('codecswitch:config', { detail: last }));

  const load = () => api.storage.local.get('config').then((r) => {
    const c = r && r.config;
    const off = !!(c && Array.isArray(c.off) && c.off.includes(host));
    last = JSON.stringify(c ? { video: c.video, quality: c.quality, active: !off } : null);
    cache();
    send();
  }).catch(() => {});

  window.addEventListener('codecswitch:hello', () => { if (last !== null) send(); else load(); });
  window.addEventListener('codecswitch:used', () => { used = true; cache(); });
  api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.config) load();
  });
  // the popup asks the top frame which site the tab shows
  if (window.top === window) {
    api.runtime.onMessage.addListener((msg, sender, reply) => {
      if (msg && msg.type === 'codecswitch:host') reply({ host });
    });
  }
  load();
})();
