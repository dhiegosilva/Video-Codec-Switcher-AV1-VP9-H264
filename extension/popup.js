// Popup: choose the video codec order.
//
// Hardware detection uses only what the browser tells any web page:
// navigator.mediaCapabilities.decodingInfo() (powerEfficient = decoded by the graphics chip), the
// WebGL renderer string and navigator.hardwareConcurrency. Settings stay in this browser, unless you turn on browser sync.
(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const t = (key, ...subs) => api.i18n.getMessage(key, subs.map(String)) || key;

  const VIDEO = [
    { id: 'av1',  name: 'AV1',         mime: 'video/mp4; codecs="av01.0.08M.08"', note: 'noteAv1' },
    { id: 'vp9',  name: 'VP9',         mime: 'video/webm; codecs="vp09.00.40.08"', note: 'noteVp9' },
    { id: 'h264', name: 'H.264 (AVC)', mime: 'video/mp4; codecs="avc1.640028"', note: 'noteH264' },
  ];
  const DEFAULT_VIDEO = ['vp9', 'h264', 'av1'];
  const QUALITY = ['av1', 'vp9', 'h264'];    // best picture per bit first
  const CPU_COST = ['h264', 'vp9', 'av1'];   // cheapest to decode in software first

  const $ = (id) => document.getElementById(id);
  const threads = navigator.hardwareConcurrency || 0;
  const state = {
    info: {}, order: [], on: new Set(), rec: [], host: '', sync: false,
    config: { video: DEFAULT_VIDEO, ui: DEFAULT_VIDEO, quality: true, off: [], sites: {} },
  };

  function gpuName() {
    try {
      const gl = document.createElement('canvas').getContext('webgl');
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const raw = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
      const m = raw.match(/^ANGLE \(([^,]+),\s*(.+)\)$/);
      if (m) {
        const dev = m[2].replace(/\s*\(.*$/, '').replace(/,.*$/, '').trim();
        return dev.toLowerCase().includes(m[1].trim().toLowerCase()) ? dev : `${m[1].trim()} ${dev}`;
      }
      return raw;
    } catch (e) { return ''; }
  }

  async function probe(c) {
    try {
      const r = await navigator.mediaCapabilities.decodingInfo({
        type: 'media-source',
        video: { contentType: c.mime, width: 1920, height: 1080, bitrate: 6e6, framerate: 30 },
      });
      return { supported: r.supported, hw: r.supported && r.powerEfficient && r.smooth };
    } catch (e) { return { supported: false, hw: false }; }
  }

  function recommend() {
    const ok = (id) => state.info[id].supported;
    const hw = QUALITY.filter((id) => ok(id) && state.info[id].hw);
    const sw = CPU_COST.filter((id) => ok(id) && !state.info[id].hw);
    return [...hw, ...sw, ...DEFAULT_VIDEO.filter((id) => !ok(id))];
  }

  function reason(c) {
    const i = state.info[c.id];
    if (!i.supported) return t('reasonUnsupported', c.name);
    const best = c.id === state.rec[0];
    const key = i.hw ? (best ? 'reasonHwBest' : 'reasonHw') : (best ? 'reasonSwBest' : 'reasonSw');
    return `${t(key, c.name)} ${t(c.note)}`;
  }

  const enabled = () => state.order.filter((id) => state.on.has(id) && state.info[id].supported);

  // ---- settings -------------------------------------------------------------------------------
  const ownSite = () => (state.host && state.config.sites[state.host]) || null;
  const mode = () => (state.config.off.includes(state.host) ? 'off' : ownSite() ? 'own' : 'default');

  // the list shows this site's settings when it has its own, else the general ones
  function showScope() {
    const s = ownSite() || state.config;
    const ui = Array.isArray(s.ui) ? s.ui : (s.ui && s.ui.video) || s.video || DEFAULT_VIDEO;
    state.order = [...ui, ...DEFAULT_VIDEO].filter((id, i, a) => DEFAULT_VIDEO.includes(id) && a.indexOf(id) === i);
    state.on = new Set(s.video || DEFAULT_VIDEO);
  }

  function adopt(config) {
    const c = config || {};
    state.config = {
      video: c.video || DEFAULT_VIDEO,
      ui: c.ui || c.video || DEFAULT_VIDEO,
      quality: c.quality !== false,
      off: Array.isArray(c.off) ? c.off : [],
      sites: c.sites && typeof c.sites === 'object' ? c.sites : {},
    };
    $('quality').checked = state.config.quality;
    showScope();
  }

  async function write() {
    await api.storage.local.set({ config: state.config });
    if (state.sync) await api.storage.sync.set({ config: state.config }).catch(() => {});
  }
  function save() {
    const scope = ownSite() || state.config;
    scope.video = enabled();
    scope.ui = state.order.slice();
    return write();
  }

  // ---- tooltip --------------------------------------------------------------------------------
  const tooltip = $('tooltip');
  function showTip(e) {
    const el = e.target.closest && e.target.closest('.codec');
    if (!el) { tooltip.hidden = true; return; }
    tooltip.textContent = el.dataset.tip;
    tooltip.hidden = false;
    const r = el.getBoundingClientRect();
    const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
    let top = r.bottom + 4;
    if (top + h > window.innerHeight - 4) top = Math.max(4, r.top - h - 4);
    tooltip.style.left = `${Math.min(Math.max(6, r.left + 8), Math.max(6, window.innerWidth - w - 6))}px`;
    tooltip.style.top = `${top}px`;
  }
  document.addEventListener('mouseover', showTip);
  document.addEventListener('focusin', showTip);
  document.addEventListener('mouseleave', () => { tooltip.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') tooltip.hidden = true; });

  // ---- list -----------------------------------------------------------------------------------
  function render() {
    const ol = $('video-list');
    ol.replaceChildren();
    state.order.forEach((id, idx) => {
      const c = VIDEO.find((x) => x.id === id);
      const i = state.info[id];
      const li = document.createElement('li');
      li.className = `codec${i.supported ? '' : ' unsupported'}`;
      li.tabIndex = 0;
      li.dataset.tip = reason(c);

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = i.supported && state.on.has(id);
      cb.disabled = !i.supported;
      cb.setAttribute('aria-label', t('useCodec', c.name));
      cb.addEventListener('change', () => {
        if (cb.checked) state.on.add(id); else state.on.delete(id);
        if (!enabled().length) { state.on.add(id); cb.checked = true; return; }   // never all off
        save();
        render();
      });

      const name = document.createElement('span');
      name.className = 'name';
      const b = document.createElement('b');
      b.textContent = c.name;
      b.dir = 'ltr';
      name.append(b);
      if (id === state.rec[0] && i.supported) {
        const r = document.createElement('span');
        r.className = 'rec';
        r.textContent = `(${t('recommended')})`;
        name.append(r);
      }

      const chip = document.createElement('span');
      chip.className = `chip ${!i.supported ? 'no' : i.hw ? 'hw' : 'sw'}`;
      chip.textContent = t(!i.supported ? 'notSupported' : i.hw ? 'hardware' : 'software');

      const move = document.createElement('span');
      move.className = 'move';
      [['▲', -1, 'moveUp'], ['▼', 1, 'moveDown']].forEach(([glyph, d, key]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = glyph;
        btn.setAttribute('aria-label', t(key, c.name));
        btn.disabled = idx + d < 0 || idx + d >= state.order.length;
        btn.addEventListener('click', () => {
          const j = idx + d;
          [state.order[idx], state.order[j]] = [state.order[j], state.order[idx]];
          save();
          render();
          const again = ol.children[j];
          if (again) again.focus();
        });
        move.append(btn);
      });

      li.append(cb, name, chip, move);
      ol.append(li);
    });
    const wanted = state.rec.filter((id) => state.info[id].supported);
    $('video-recommended').classList.toggle('hint', JSON.stringify(enabled()) !== JSON.stringify(wanted));
    $('yt-av1').hidden = !(enabled().includes('av1') && !enabled().includes('vp9'));
  }

  // ---- this tab: site settings and the videos on it -------------------------------------------
  const frames = new Map();   // frameId -> { items, at }

  function renderMedia() {
    const list = [...frames.values()].filter((f) => Date.now() - f.at < 4000).flatMap((f) => f.items);
    list.sort((a, b) => (b.state !== 'paused') - (a.state !== 'paused') || b.w * b.h - a.w * a.h);
    $('no-media').hidden = list.length > 0;
    $('media').hidden = !list.length;
    $('media').replaceChildren(...list.slice(0, 5).map((m) => {
      const li = document.createElement('li');
      li.className = 'codec';
      const name = document.createElement('span');
      name.className = 'name';
      const b = document.createElement('b');
      b.textContent = m.codec ? String(m.codec) : t('codecUnknown');
      b.dir = m.codec ? 'ltr' : 'auto';
      const detail = document.createElement('span');
      detail.className = 'muted detail';
      detail.textContent = [
        m.w && m.h ? `\u2066${Number(m.w)}\u00d7${Number(m.h)}\u2069` : '',
        t(m.kind === 'stream' ? 'kindStream' : 'kindFile'),
        m.state === 'playing' ? t('statePlaying') : m.state === 'paused' ? t('statePaused') : '',
        m.dropped > 0 ? t('dropped', Number(m.dropped)) : '',
      ].filter(Boolean).join(' \u00b7 ');
      name.append(b, detail);
      li.append(name);
      const info = m.id && state.info[m.id];
      if (m.state === 'blocked' || (info && info.supported)) {
        const chip = document.createElement('span');
        chip.className = `chip ${m.state === 'blocked' ? 'no' : info.hw ? 'hw' : 'sw'}`;
        chip.textContent = t(m.state === 'blocked' ? 'stateBlocked' : info.hw ? 'hardware' : 'software');
        li.append(chip);
      }
      return li;
    }));
  }

  async function thisTab() {
    let tab, host;
    try {
      [tab] = await api.tabs.query({ active: true, currentWindow: true });
      host = (await api.tabs.sendMessage(tab.id, { type: 'codecswitch:host' }, { frameId: 0 })).host;
    } catch (e) { return; }        // browser pages and the stores have no content script
    if (!host) return;
    state.host = host;
    showScope();
    render();
    $('site').hidden = false;
    $('site-label').textContent = t('siteLabel', host);
    $('site-mode').value = mode();
    $('site-mode').addEventListener('change', (e) => {
      const c = state.config;
      c.off = c.off.filter((h) => h !== host);
      if (e.target.value === 'off') c.off.push(host);
      if (e.target.value === 'own') c.sites[host] = c.sites[host] || { video: c.video.slice(), ui: c.ui.slice() };
      if (e.target.value === 'default') delete c.sites[host];
      showScope();
      render();
      write();
    });
    $('reload').addEventListener('click', () => { api.tabs.reload(tab.id); window.close(); });

    $('playing').hidden = false;
    api.runtime.onMessage.addListener((msg, sender) => {
      if (msg && msg.type === 'codecswitch:media' && sender.tab && sender.tab.id === tab.id && Array.isArray(msg.items)) {
        frames.set(sender.frameId, { items: msg.items, at: Date.now() });
        renderMedia();
      }
    });
    const ask = () => {
      Promise.resolve(api.tabs.sendMessage(tab.id, { type: 'codecswitch:report' })).catch(() => {});
      renderMedia();
    };
    ask();
    setTimeout(ask, 500);          // the codec of a video file is known after the first question
    setInterval(ask, 1500);
  }

  // ---- start ----------------------------------------------------------------------------------
  async function stored() {
    const local = await api.storage.local.get(['config', 'sync']);
    state.sync = !!local.sync;
    $('sync').checked = state.sync;
    if (!state.sync) return local.config;
    try { return (await api.storage.sync.get('config')).config || local.config; } catch (e) { return local.config; }
  }

  async function start() {
    document.documentElement.lang = api.i18n.getUILanguage();
    document.documentElement.dir = api.i18n.getMessage('@@bidi_dir') || 'ltr';
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    const gpu = gpuName();
    $('device').textContent = t('device', gpu || t('gpuUnknown'), threads || '?');

    for (const c of VIDEO) state.info[c.id] = await probe(c);
    state.rec = recommend();
    adopt(await stored());
    render();
    thisTab();
  }

  $('video-recommended').addEventListener('click', () => {
    state.order = state.rec.slice();
    state.on = new Set(state.rec.filter((id) => state.info[id].supported));
    save();
    render();
  });
  $('quality').addEventListener('change', (e) => { state.config.quality = e.target.checked; write(); });
  $('sync').addEventListener('change', async (e) => {
    state.sync = e.target.checked;
    await api.storage.local.set({ sync: state.sync });
    if (!state.sync) return;
    // settings already in the account win over the ones on this device
    const remote = (await api.storage.sync.get('config').catch(() => ({}))).config;
    if (remote) {
      adopt(remote);
      $('site-mode').value = mode();
      render();
    }
    write();
  });
  $('reset').addEventListener('click', async () => {
    await api.storage.local.remove('config');
    if (state.sync) await api.storage.sync.remove('config').catch(() => {});
    adopt(null);
    $('site-mode').value = 'default';
    render();
  });

  start();
})();
