// Popup: choose the video codec order.
//
// Hardware detection uses only what the browser tells any web page:
// navigator.mediaCapabilities.decodingInfo() (powerEfficient = decoded by the graphics chip), the
// WebGL renderer string and navigator.hardwareConcurrency. Settings stay in this browser.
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
  const state = { info: {}, order: [], on: new Set(), quality: true, off: [], rec: [] };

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
  const save = () => api.storage.local.set({
    config: { video: enabled(), quality: state.quality, off: state.off, ui: state.order },
  });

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
  }

  // ---- this site ------------------------------------------------------------------------------
  async function siteSwitch() {
    let tab, host;
    try {
      [tab] = await api.tabs.query({ active: true, currentWindow: true });
      host = (await api.tabs.sendMessage(tab.id, { type: 'codecswitch:host' }, { frameId: 0 })).host;
    } catch (e) { return; }        // browser pages and the stores have no content script
    if (!host) return;
    $('site').hidden = false;
    $('site-label').textContent = t('siteOn', host);
    $('site-on').checked = !state.off.includes(host);
    $('site-on').addEventListener('change', (e) => {
      state.off = state.off.filter((h) => h !== host);
      if (!e.target.checked) state.off.push(host);
      save();
    });
    $('reload').addEventListener('click', () => { api.tabs.reload(tab.id); window.close(); });
  }

  // ---- start ----------------------------------------------------------------------------------
  function load(config) {
    const ui = (config && (Array.isArray(config.ui) ? config.ui : config.ui && config.ui.video)) || (config && config.video) || DEFAULT_VIDEO;
    state.order = [...ui, ...DEFAULT_VIDEO].filter((id, i, a) => DEFAULT_VIDEO.includes(id) && a.indexOf(id) === i);
    state.on = new Set((config && config.video) || DEFAULT_VIDEO);
    state.quality = !(config && config.quality === false);
    state.off = (config && Array.isArray(config.off) && config.off) || [];
    $('quality').checked = state.quality;
  }

  async function start() {
    document.documentElement.lang = api.i18n.getUILanguage();
    document.documentElement.dir = api.i18n.getMessage('@@bidi_dir') || 'ltr';
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    const gpu = gpuName();
    $('device').textContent = t('device', gpu || t('gpuUnknown'), threads || '?');

    for (const c of VIDEO) state.info[c.id] = await probe(c);
    state.rec = recommend();
    load((await api.storage.local.get('config')).config);
    render();
    siteSwitch();
  }

  $('video-recommended').addEventListener('click', () => {
    state.order = state.rec.slice();
    state.on = new Set(state.rec.filter((id) => state.info[id].supported));
    save();
    render();
  });
  $('quality').addEventListener('change', (e) => { state.quality = e.target.checked; save(); });
  $('reset').addEventListener('click', async () => {
    await api.storage.local.remove('config');
    load(null);
    $('site-on').checked = true;
    render();
  });

  start();
})();
