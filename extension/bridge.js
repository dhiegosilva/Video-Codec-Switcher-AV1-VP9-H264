// Bridge between the extension's settings and the page script (codec-switch.js).
//
// The page script runs in the page's own JS world and cannot use the extension storage; this script
// runs in the extension's isolated world, reads the settings and hands them over as a DOM event
// carrying a JSON string. Only what this one page needs is handed over: the codec order and whether
// the extension is on for this site (never the list of your sites).
//
// Video files (not streams) are handled here: their codec is read with detect.js, only when a codec
// is unticked or the popup lists the page's videos. The page gives no address and gets no answer.
(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const CACHE = 'codecswitch.cfg';   // localStorage of the page: read synchronously on the next load
  const host = location.hostname;
  let last = null;                   // JSON string for this page ("null" = defaults)
  let used = false;                  // the page has asked about video codecs
  let badge = true;                  // the toolbar icon shows the playing codec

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
    videos.forEach(enforce);
    badge = !c || c.badge !== false;
    if (badge) update();
    else if (sent) tell([]);
  }).catch(() => {});

  // ---- "blocked" notice -------------------------------------------------------------------------
  const NAMES = { av1: 'AV1', vp9: 'VP9', h264: 'H.264' };
  const told = new Set();
  const notice = (id) => {
    const name = NAMES[id];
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
  };
  window.addEventListener('codecswitch:blocked', (ev) => notice(ev.detail));     // a stream the page script refused

  // ---- video files --------------------------------------------------------------------------------
  const videos = new Set();
  const found = new WeakMap();      // video element -> { url, codecs, reason, settled, at, done }
  const stopped = new WeakMap();    // video element -> url it was stopped for

  // the ticked codecs, or null while nothing is to be blocked
  const ticked = () => {
    const c = JSON.parse(last || 'null');
    const list = c && c.active !== false && Array.isArray(c.video) ? c.video.filter((id) => NAMES[id]) : [];
    return list.length && list.length < Object.keys(NAMES).length ? list : null;
  };
  // a file from a server, or one the page downloaded and plays from memory (blob:)
  const isFile = (v) => /^https?:/.test(v.currentSrc) || (/^blob:/.test(v.currentSrc) && !v.srcObject);

  const lookUp = (v) => {
    const url = v.currentSrc;
    let f = found.get(v);
    if (!f || f.url !== url || (f.settled && !f.codecs.length && Date.now() - f.at > 10000)) {
      f = { url, codecs: [], reason: '', settled: false };
      found.set(v, f);
      // blob: addresses only work inside the page's origin; a stream's blob: cannot be fetched at all
      f.done = Promise.resolve()
        .then(() => (url.startsWith('blob:') ? globalThis.codecSwitchDetect(url) : api.runtime.sendMessage({ type: 'codecswitch:probe', url })))
        .then((r) => { f.codecs = (r && r.codecs) || []; f.reason = (r && r.reason) || 'refused'; }, () => { f.reason = 'refused'; })
        .then(() => { f.settled = true; f.at = Date.now(); update(); });
    }
    return f;
  };

  const enforce = (v) => {
    if (!ticked() || !isFile(v) || !v.videoWidth) return;   // only a video that is really showing this file
    const f = lookUp(v);
    f.done.then(() => {
      const list = ticked();
      // a playlist with several codecs is only stopped when none of them may play
      if (!list || v.currentSrc !== f.url || !f.codecs.length || !f.codecs.every((c) => NAMES[c] && !list.includes(c))) return;
      stopped.set(v, f.url);
      v.pause();
      notice(f.codecs[0]);
    });
  };
  const onMedia = (ev) => enforce(ev.target);
  // something changed that the toolbar badge shows
  const onChange = (ev) => {
    if (!(ev.target instanceof HTMLVideoElement)) return;
    update();
    if (ev.type === 'playing') setTimeout(update, 3000);      // by then the frame rate can be told
  };
  const CHANGES = ['playing', 'pause', 'ended', 'emptied', 'resize'];
  const add = (v) => {
    if (!(v instanceof HTMLVideoElement)) return;
    videos.add(v);
    ['loadedmetadata', 'playing'].forEach((n) => v.addEventListener(n, onMedia));   // once, however often it is added
    CHANGES.forEach((n) => v.addEventListener(n, onChange));
    enforce(v);
  };
  CHANGES.forEach((n) => document.addEventListener(n, onChange, true));
  ['loadedmetadata', 'playing'].forEach((n) => document.addEventListener(n, (ev) => add(ev.target), true));
  window.addEventListener('codecswitch:video', (ev) => {
    const v = ev.relatedTarget || ev.composedPath()[0];
    if (v instanceof HTMLVideoElement) { add(v); return; }
    if (!(v instanceof Element)) return;
    // inside a closed shadow root only its host shows
    const shadow = (api.dom && api.dom.openOrClosedShadowRoot && api.dom.openOrClosedShadowRoot(v)) || v.openOrClosedShadowRoot;
    if (shadow) shadow.querySelectorAll('video').forEach(add);
  }, true);

  const fileItems = () => {
    const items = [];
    videos.forEach((v) => {
      if (!v.isConnected && v.paused) { videos.delete(v); return; }
      if (!isFile(v) || !v.videoWidth) return;
      // for the badge alone, only a video that plays is worth reading
      if (!forPopup && v.paused && !found.has(v)) return;
      const f = lookUp(v);
      // a blob: that cannot be fetched is a stream, which the page script lists
      if (f.url.startsWith('blob:') && (!f.settled || f.reason === 'refused')) return;
      const item = { kind: 'file', codec: f.codecs.map((c) => NAMES[c] || c).join(' / '), id: null, w: v.videoWidth, h: v.videoHeight,
        state: stopped.get(v) === f.url && v.paused ? 'blocked' : v.paused ? 'paused' : 'playing', dropped: 0, frames: 0, time: v.currentTime };
      if (f.settled && !f.codecs.length) item.reason = f.reason;
      if (f.codecs.length === 1 && NAMES[f.codecs[0]]) item.id = f.codecs[0];
      try {
        const q = v.getVideoPlaybackQuality();
        item.dropped = q.droppedVideoFrames; item.frames = q.totalVideoFrames;
      } catch (e) { /* not there */ }
      items.push(item);
    });
    return items;
  };

  // ---- the videos of this frame, for the popup's list and the toolbar badge --------------------
  let sent = false;          // something was listed before, so an empty list is news
  let forPopup = false;      // the popup asked (events are delivered while dispatching)
  let timer = 0;
  const tell = (items) => {
    sent = items.length > 0;
    Promise.resolve().then(() => api.runtime.sendMessage({ type: 'codecswitch:media', badge, items })).catch(() => {});
  };
  const report = () => window.dispatchEvent(new Event('codecswitch:report'));
  const update = () => {
    if (!badge) return;
    clearTimeout(timer);
    timer = setTimeout(report, 300);
  };
  window.addEventListener('codecswitch:media', (ev) => {
    let items;
    try { items = JSON.parse(ev.detail); } catch (e) { return; }
    if (!Array.isArray(items)) return;
    document.querySelectorAll('video').forEach(add);
    items = items.concat(fileItems());
    items.sort((a, b) => (b.state !== 'paused') - (a.state !== 'paused') || b.w * b.h - a.w * a.h);
    if (items.length || sent) tell(items.slice(0, 4));
  });

  window.addEventListener('codecswitch:hello', () => { if (last !== null) send(); else load(); });
  window.addEventListener('codecswitch:used', () => { used = true; cache(); });
  api.storage.onChanged.addListener((changes) => { if (changes.config || changes.sync) load(); });
  api.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg) return;
    // the popup asks the top frame which site the tab shows, and every frame for its videos
    if (msg.type === 'codecswitch:host' && window.top === window) reply({ host });
    else if (msg.type === 'codecswitch:report') { forPopup = true; report(); forPopup = false; }
  });
  load();
})();
