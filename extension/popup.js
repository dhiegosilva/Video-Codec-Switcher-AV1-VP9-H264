// Popup: choose the video codec order.
//
// Hardware detection uses only what the browser tells any web page:
// navigator.mediaCapabilities.decodingInfo() (decoder.js; powerEfficient = decoded by the graphics chip), the
// WebGL renderer string and navigator.hardwareConcurrency. Settings stay in this browser, unless you turn on browser sync.
(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const t = (key, ...subs) => api.i18n.getMessage(key, subs.map(String)) || key;

  const VIDEO = [
    { id: 'av1',  name: 'AV1',         note: 'noteAv1' },
    { id: 'vp9',  name: 'VP9',         note: 'noteVp9' },
    { id: 'h264', name: 'H.264 (AVC)', note: 'noteH264' },
  ];
  const WHY = { refused: 'whyRefused', encrypted: 'whyEncrypted', format: 'whyFormat', worker: 'whyWorker', live: 'whyLive' };
  const DEFAULT_VIDEO = ['vp9', 'h264', 'av1'];
  const QUALITY = ['av1', 'vp9', 'h264'];    // best picture per bit first
  const CPU_COST = ['h264', 'vp9', 'av1'];   // cheapest to decode in software first

  const $ = (id) => document.getElementById(id);
  const threads = navigator.hardwareConcurrency || 0;
  const state = {
    info: {}, order: [], on: new Set(), rec: [], host: '', sync: false,
    config: { video: DEFAULT_VIDEO, ui: DEFAULT_VIDEO, quality: true, badge: true, off: [], sites: {} },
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
      badge: c.badge !== false,
      off: Array.isArray(c.off) ? c.off : [],
      sites: c.sites && typeof c.sites === 'object' ? c.sites : {},
    };
    $('quality').checked = state.config.quality;
    $('badge').checked = state.config.badge;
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
    const el = e.target.closest && e.target.closest('[data-tip]');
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

  let listed = null;
  // what the graphics chip does with a video of that size and frame rate, once known
  const measured = new Map();
  function decoderFor(m) {
    const fps = globalThis.codecSwitchFps(m.key, m.frames, m.time);
    const key = `${m.id} ${m.w}x${m.h} ${fps}`;
    if (!measured.has(key)) {
      measured.set(key, null);
      globalThis.codecSwitchDecoder(m.id, m.w, m.h, fps).then((r) => { measured.set(key, r); renderMedia(); });
    }
    return measured.get(key);
  }

  // a stream decoded by the processor that loses frames: the codec this device handles best
  function better(m, info) {
    const best = state.rec[0];
    const losing = m.dropped > 30 && m.dropped > m.frames * 0.03;
    return state.host && m.kind === 'stream' && m.state === 'playing' && info && !info.hw && losing &&
      best !== m.id && state.info[best].supported ? best : null;
  }

  function useHere(id) {
    const c = state.config;
    const scope = ownSite() || c;
    const ticked = [id, ...(scope.video || DEFAULT_VIDEO).filter((x) => x !== id)];
    c.sites[state.host] = { video: ticked, ui: [id, ...state.order.filter((x) => x !== id)] };
    c.off = c.off.filter((h) => h !== state.host);
    $('site-mode').value = 'own';
    showScope();
    render();
    write().then(() => api.tabs.reload(state.tab));
  }

  function renderMedia() {
    const list = [...frames.entries()].filter(([, f]) => Date.now() - f.at < 4000)
      .flatMap(([frame, f]) => f.items.map((m) => ({ ...m, key: `${frame} ${m.id} ${m.w}x${m.h}` })));
    list.sort((a, b) => (b.state !== 'paused') - (a.state !== 'paused') || b.w * b.h - a.w * a.h);
    $('no-media').hidden = list.length > 0;
    $('media').hidden = !list.length;
    const rows = list.slice(0, 5).map((m) => {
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
      if (!m.codec && WHY[m.reason]) {
        const why = document.createElement('span');
        why.className = 'detail why';
        why.textContent = t(WHY[m.reason]);
        name.append(why);
      }
      li.append(name);
      const info = m.id && state.info[m.id] ? decoderFor(m) : null;
      if (m.state === 'blocked' || (info && info.supported)) {
        const chip = document.createElement('span');
        chip.className = `chip ${m.state === 'blocked' ? 'no' : info.hw ? 'hw' : 'sw'}`;
        chip.textContent = t(m.state === 'blocked' ? 'stateBlocked' : info.hw ? 'hardware' : 'software');
        li.append(chip);
      }
      const other = better(m, info);
      if (other) {
        const fix = document.createElement('button');
        fix.type = 'button';
        fix.className = 'fix';
        fix.textContent = t('switchTo', VIDEO.find((x) => x.id === other).name);
        fix.addEventListener('click', () => useHere(other));
        li.append(fix);
      }
      return li;
    });
    const shown = rows.map((r) => r.textContent).join('\n');
    if (shown === listed) return;
    listed = shown;
    $('media').replaceChildren(...rows);
  }

  async function thisTab() {
    let tab, host;
    try {
      [tab] = await api.tabs.query({ active: true, currentWindow: true });
      host = (await api.tabs.sendMessage(tab.id, { type: 'codecswitch:host' }, { frameId: 0 })).host;
    } catch (e) { return; }        // browser pages and the stores have no content script
    if (!host) return;
    state.host = host;
    state.tab = tab.id;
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
    $('about').dataset.tip = ['videoHint', 'otherSites', 'applies'].map((k) => t(k)).join('\n\n');
    $('about').setAttribute('aria-label', $('about').dataset.tip);
    $('coffee').dataset.tip = t('coffee');
    const gpu = gpuName();
    $('device').textContent = t('device', gpu || t('gpuUnknown'), threads || '?');

    for (const c of VIDEO) state.info[c.id] = await globalThis.codecSwitchDecoder(c.id, 1920, 1080, 30);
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
  $('badge').addEventListener('change', (e) => { state.config.badge = e.target.checked; write(); });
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
