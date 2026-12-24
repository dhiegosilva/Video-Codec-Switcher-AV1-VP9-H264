// Video Codec Switcher AV1/VP9/H264
//
// Video sites ask the browser which codecs it can play and then stream one of those. This script
// answers those questions according to the order chosen in the popup (default: VP9, H.264, AV1).
// It patches MediaSource.isTypeSupported, HTMLMediaElement.canPlayType,
// navigator.mediaCapabilities.decodingInfo and, for DRM players, requestMediaKeySystemAccess.
// Audio is never touched.
//
// Unticked codecs are blocked everywhere, also when a site does not ask: MediaSource refuses a
// stream in that codec (here), and a video file in it is paused (bridge.js with detect.js).
//
// Among the ticked codecs:
//
// Other sites (gentle): codecs ranked below your first choice are hidden, except H.264, which stays
// as the fallback nearly every site has.
//
// YouTube (strict, because it offers every codec): only the first codec is visible. If the player
// shows its error overlay for a video that is itself playable, that one video moves down one level
// (first two codecs, then all ticked ones) and the page reloads once. The level is kept in
// sessionStorage for failed video ids only.
//
// Runs in the page's own JS world before the page's scripts. Collects nothing, no network access.
(() => {
  'use strict';

  const KNOWN = [
    { id: 'av1',  re: /^av0?1(\.|$)/i },
    { id: 'vp9',  re: /^vp0?9(\.|$)/i },
    { id: 'h264', re: /^avc[13](\.|$)/i },
  ];
  const IDS = KNOWN.map((k) => k.id);
  const DEFAULT = { video: ['vp9', 'h264', 'av1'], quality: true, active: true };
  const YOUTUBE = /(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname);

  const STORE = 'codecswitch.tier';         // sessionStorage: { "<videoId>": tier }
  const SIG = 'codecswitch.sig';            // sessionStorage: the settings those tiers belong to
  const RELOADED = 'codecswitch.reloaded';  // sessionStorage: settings already reloaded for (loop guard)
  const CACHE = 'codecswitch.cfg';          // localStorage: last settings, written by bridge.js

  // ---- configuration --------------------------------------------------------------------------
  const parse = (text) => {
    try {
      const raw = JSON.parse(text);
      if (raw && typeof raw === 'object') {
        const video = Array.isArray(raw.video)
          ? raw.video.filter((id, i, a) => IDS.includes(id) && a.indexOf(id) === i) : [];
        return { video: video.length ? video : DEFAULT.video, quality: raw.quality !== false, active: raw.active !== false };
      }
    } catch (e) { /* not valid: default */ }
    return DEFAULT;
  };
  const sig = (c) => JSON.stringify(c);

  // The page may ask about codecs before the asynchronous storage read answers, so start from the
  // copy bridge.js left in localStorage.
  let cfg = DEFAULT;
  try { cfg = parse(localStorage.getItem(CACHE)); } catch (e) { /* storage blocked: default */ }

  // ---- codec strings --------------------------------------------------------------------------
  const codecsOf = (type) => {
    if (typeof type !== 'string') return [];
    const m = type.match(/codecs\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s]+))/i);
    const s = m ? (m[1] || m[2] || m[3] || '') : '';
    return s.split(',').map((c) => c.trim()).filter(Boolean);
  };
  const knownOf = (codec) => KNOWN.find((k) => k.re.test(codec));

  // ---- YouTube only ---------------------------------------------------------------------------
  const memory = {};
  const readStore = () => {
    try { return JSON.parse(sessionStorage.getItem(STORE) || '{}') || {}; } catch (e) { return null; }
  };
  const writeStore = (obj) => {
    try { sessionStorage.setItem(STORE, JSON.stringify(obj)); return true; } catch (e) { return false; }
  };
  // tiers belong to one set of settings: other settings start every video at tier 1 again
  const syncTiers = () => {
    if (!YOUTUBE) return;
    try {
      if (sessionStorage.getItem(SIG) === sig(cfg)) return;
      sessionStorage.setItem(SIG, sig(cfg));
    } catch (e) { return; }
    Object.keys(memory).forEach((k) => delete memory[k]);
    writeStore({});
  };

  const player = () => document.getElementById('movie_player') || document.querySelector('.html5-video-player');

  const urlVideoId = () => {
    try {
      const u = new URL(location.href);
      return u.searchParams.get('v') ||
        (u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{6,})/) || [])[1] || '';
    } catch (e) { return ''; }
  };
  // The player knows better than the address when a video is loaded inside the same page.
  const videoId = () => {
    const fromUrl = urlVideoId();
    if (!fromUrl) return '';
    try {
      const p = player();
      const d = p && p.getVideoData && p.getVideoData();
      if (d && typeof d.video_id === 'string' && /^[\w-]{6,}$/.test(d.video_id)) return d.video_id;
    } catch (e) { /* player not ready: the address will do */ }
    return fromUrl;
  };

  // Some videos offer a codec only in low resolution (VP9 at 360p while H.264 and AV1 reach 1080p).
  // Per video, the codecs that reach the best useful resolution go first.
  const origSupported = (window.MediaSource && typeof MediaSource.isTypeSupported === 'function')
    ? MediaSource.isTypeSupported.bind(MediaSource) : () => true;
  const scores = {};                                   // videoId -> { vp9: 10801, h264: 10801 }

  const scoreFormats = (resp) => {
    const id = resp && resp.videoDetails && resp.videoDetails.videoId;
    const formats = resp && resp.streamingData && resp.streamingData.adaptiveFormats;
    if (!id || !Array.isArray(formats) || scores[id]) return;
    const sc = {};
    formats.forEach((f) => {
      if (!f || typeof f.mimeType !== 'string' || f.mimeType.slice(0, 5) !== 'video') return;
      const known = codecsOf(f.mimeType).map(knownOf).find(Boolean);
      if (!known || !origSupported(f.mimeType)) return;
      const score = (f.height || 0) * 10 + ((f.fps || 30) >= 50 ? 1 : 0);   // height first, then 60 fps
      if (!(sc[known.id] >= score)) sc[known.id] = score;
    });
    scores[id] = sc;
  };

  // The player response of an in-page navigation arrives through Response.json(); reading it there
  // puts us ahead of the player's codec questions.
  if (YOUTUBE && window.Response && typeof Response.prototype.json === 'function') {
    const origJson = Response.prototype.json;
    Response.prototype.json = function () {
      const promise = origJson.call(this);
      try {
        if (/\/youtubei\/v1\/player(\?|$)/.test(this.url)) promise.then(scoreFormats, () => {});
      } catch (e) { /* never get in the way */ }
      return promise;
    };
  }

  const scoresFor = (id) => {
    if (!scores[id]) {
      try { scoreFormats(window.ytInitialPlayerResponse); } catch (e) { /* not there yet */ }
      try { const p = player(); scoreFormats(p && p.getPlayerResponse && p.getPlayerResponse()); } catch (e) { /* ditto */ }
    }
    return scores[id] || null;
  };

  // nothing above the screen's own height counts (but at least 1080p)
  const targetScore = () => {
    let h = 1080;
    try { h = Math.max(1080, Math.round(screen.height * (window.devicePixelRatio || 1))); } catch (e) { /* 1080 */ }
    return h * 10 + 1;
  };

  const listFor = (id) => {
    const list = cfg.video;
    if (!cfg.quality || !id || list.length < 2) return list;
    const sc = scoresFor(id);
    if (!sc) return list;
    const cap = targetScore();
    const reach = (c) => Math.min(sc[c] || 0, cap);
    const best = Math.max(0, ...list.map(reach));
    if (!best) return list;
    const k = list.findIndex((c) => reach(c) >= best);
    return k > 0 ? list.slice(k).concat(list.slice(0, k)) : list;
  };

  const maxTier = () => cfg.video.length;
  const unticked = (codec) => cfg.active && !cfg.video.includes(codec);
  const tierFor = (id) => {
    if (!id) return 0;                    // no video on this page (home, search)
    const stored = readStore();
    const t = Math.max((stored && stored[id]) || 1, memory[id] || 1);
    return Math.min(Math.max(t, 1), maxTier());
  };

  const hiddenOnYouTube = (codec, id) => {
    if (!cfg.video.includes(codec)) return true;        // switched off by the user, always
    const tier = tierFor(id);
    const list = listFor(id);
    const keep = list.slice(0, tier === 0 ? Math.min(2, list.length) : tier);
    // YouTube only streams AV1 when VP9 is visible too, so AV1 never travels without VP9.
    if (keep.includes('av1') && !keep.includes('vp9')) keep.push('vp9');
    return !keep.includes(codec);
  };

  // ---- other sites ----------------------------------------------------------------------------
  const hiddenElsewhere = (codec) => {
    const rank = cfg.video.indexOf(codec);
    if (rank < 0) return true;                          // switched off by the user
    return rank > 0 && codec !== 'h264';
  };

  // ---- the three codec-support checks ---------------------------------------------------------
  let announced = false;
  const blocked = (type) => {
    const known = codecsOf(type).map(knownOf).filter(Boolean);
    if (!known.length) return false;
    if (!announced) { announced = true; window.dispatchEvent(new Event('codecswitch:used')); }
    if (!cfg.active) return false;
    if (!YOUTUBE) return known.some((k) => hiddenElsewhere(k.id));
    const id = videoId();
    return known.some((k) => hiddenOnYouTube(k.id, id));
  };

  const mse = window.MediaSource;
  if (mse && typeof mse.isTypeSupported === 'function') {
    const orig = mse.isTypeSupported.bind(mse);
    mse.isTypeSupported = (type) => (blocked(type) ? false : orig(type));
  }
  const managed = window.ManagedMediaSource;
  if (managed && typeof managed.isTypeSupported === 'function') {
    const orig = managed.isTypeSupported.bind(managed);
    managed.isTypeSupported = (type) => (blocked(type) ? false : orig(type));
  }

  const proto = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
  if (proto && typeof proto.canPlayType === 'function') {
    const orig = proto.canPlayType;
    proto.canPlayType = function (type) {
      return blocked(type) ? '' : orig.call(this, type);
    };
  }

  const mc = navigator.mediaCapabilities;
  if (mc && typeof mc.decodingInfo === 'function') {
    const orig = mc.decodingInfo.bind(mc);
    mc.decodingInfo = (config) => {
      if (blocked(config && config.video && config.video.contentType)) {
        return Promise.resolve({ supported: false, smooth: false, powerEfficient: false });
      }
      return orig(config);
    };
  }

  // ---- blocking at playback: streams ------------------------------------------------------------
  const sources = new WeakMap();      // MediaSource -> { codec, id, blocked }
  const sourceUrls = new Map();       // blob: URL -> MediaSource
  const videoCodecIn = (type) => codecsOf(type).map((c) => ({ c, k: knownOf(c) }))
    .find((x) => x.k || /^(vp0?8|hvc1|hev1|dvh1)/i.test(x.c));
  const NAMES = { av1: 'AV1', vp9: 'VP9', h264: 'H.264' };
  const nameOf = (codec) => (/^(vp0?8)/i.test(codec) ? 'VP8' : /^(hvc1|hev1|dvh1)/i.test(codec) ? 'HEVC' : codec);
  const report = (id) => window.dispatchEvent(new CustomEvent('codecswitch:blocked', { detail: id }));

  // throws like a browser that cannot play the type
  const checkStream = (source, type) => {
    const v = videoCodecIn(type);
    if (!v) return;
    const id = v.k ? v.k.id : null;
    const info = { codec: id ? NAMES[id] : nameOf(v.c), id, blocked: !!id && unticked(id) };
    if (source) sources.set(source, info);
    if (info.blocked) {
      report(id);
      throw new DOMException(`${info.codec} is blocked by Video Codec Switcher`, 'NotSupportedError');
    }
  };

  const bufferOwner = new WeakMap();  // SourceBuffer -> MediaSource
  [mse, managed].forEach((M) => {
    const p = M && M.prototype;
    if (!p || !Object.prototype.hasOwnProperty.call(p, 'addSourceBuffer')) return;
    const orig = p.addSourceBuffer;
    p.addSourceBuffer = function (type) {
      checkStream(this, type);
      const buffer = orig.call(this, type);
      bufferOwner.set(buffer, this);
      return buffer;
    };
  });
  const sb = window.SourceBuffer && window.SourceBuffer.prototype;
  if (sb && typeof sb.changeType === 'function') {
    const orig = sb.changeType;
    sb.changeType = function (type) {
      checkStream(bufferOwner.get(this), type);
      return orig.call(this, type);
    };
  }
  if (window.URL && typeof URL.createObjectURL === 'function') {
    const orig = URL.createObjectURL;
    URL.createObjectURL = function (obj) {
      const url = orig.call(URL, obj);
      try { if ((mse && obj instanceof mse) || (managed && obj instanceof managed)) sourceUrls.set(url, obj); } catch (e) { /* ignore */ }
      return url;
    };
  }

  // ---- the page's videos ------------------------------------------------------------------------
  // Video files are read and stopped by bridge.js, which hears the media events of the document
  // itself. It is told here about videos it cannot hear: inside shadow roots or not on the page.
  const seen = new Set();             // video elements (also those inside shadow roots that played)
  const announce = (v) => {
    if (v.isConnected) v.dispatchEvent(new CustomEvent('codecswitch:video', { bubbles: true, composed: true }));
    else window.dispatchEvent(new MouseEvent('codecswitch:video', { relatedTarget: v }));   // carries the element across
  };
  const track = (v) => {
    if (!(v instanceof HTMLVideoElement)) return;
    seen.add(v);
    announce(v);
  };
  ['loadedmetadata', 'play', 'playing'].forEach((name) => {
    document.addEventListener(name, (ev) => track(ev.target), true);
  });
  if (proto && typeof proto.play === 'function') {
    const orig = proto.play;
    proto.play = function () {
      if (this instanceof HTMLVideoElement && !seen.has(this)) {
        seen.add(this);
        ['loadedmetadata', 'play', 'playing'].forEach((n) => this.addEventListener(n, () => announce(this)));
        announce(this);
      }
      return orig.call(this);
    };
  }

  // streams only: what they are made of is known from the buffers above
  const describe = (v) => {
    const source = v.srcObject && sources.has(v.srcObject) ? v.srcObject : sourceUrls.get(v.currentSrc || '');
    if (!source && !v.srcObject) return null;
    const item = { kind: 'stream', codec: '', id: null, w: v.videoWidth, h: v.videoHeight, state: v.paused ? 'paused' : 'playing',
      dropped: 0, frames: 0, time: v.currentTime };
    const info = source && sources.get(source);
    if (info) { item.codec = info.codec; item.id = info.id; if (info.blocked) item.state = 'blocked'; }
    else if (window.MediaSourceHandle && v.srcObject instanceof window.MediaSourceHandle) item.reason = 'worker';   // built out of reach
    else if (window.MediaStream && v.srcObject instanceof window.MediaStream) item.reason = 'live';                // a call or camera
    else item.reason = 'format';
    try {
      const q = v.getVideoPlaybackQuality();
      item.dropped = q.droppedVideoFrames; item.frames = q.totalVideoFrames;
    } catch (e) { /* not there */ }
    return item;
  };

  window.addEventListener('codecswitch:report', () => {
    document.querySelectorAll('video').forEach((v) => seen.add(v));
    const items = [];
    seen.forEach((v) => {
      if (!v.isConnected && v.paused) { seen.delete(v); return; }
      announce(v);
      const item = describe(v);
      if (item) items.push(item);
    });
    window.dispatchEvent(new CustomEvent('codecswitch:media', { detail: JSON.stringify(items) }));
  });

  // ---- protected (DRM) players ------------------------------------------------------------------
  // Netflix and other streaming services also ask which codecs the decryption module can play.
  const nav = window.navigator;
  if (typeof nav.requestMediaKeySystemAccess === 'function') {
    const orig = nav.requestMediaKeySystemAccess.bind(nav);
    nav.requestMediaKeySystemAccess = (keySystem, configurations) => {
      let changed = false;
      let list;
      try {
        list = Array.from(configurations).map((c) => {
          const video = c && c.videoCapabilities && Array.from(c.videoCapabilities);
          if (!video || !video.length) return c;
          const kept = video.filter((v) => !blocked(v && v.contentType));
          if (kept.length === video.length) return c;
          changed = true;
          return kept.length ? Object.assign({}, c, { videoCapabilities: kept }) : null;
        }).filter(Boolean);
      } catch (e) { return orig(keySystem, configurations); }     // odd input: the browser answers
      if (!changed) return orig(keySystem, configurations);
      if (!list.length) return Promise.reject(new DOMException('Blocked by Video Codec Switcher', 'NotSupportedError'));
      return orig(keySystem, list);
    };
  }

  // ---- settings arriving ------------------------------------------------------------------------
  syncTiers();
  let firstUpdate = true;
  window.addEventListener('codecswitch:config', (ev) => {
    const next = parse(ev.detail);
    const changed = sig(next) !== sig(cfg);
    cfg = next;
    syncTiers();
    // YouTube asks very early: if the cached settings were stale, reload once. Never on other
    // sites (a reload could lose what you typed there).
    if (YOUTUBE && changed && firstUpdate) {
      try {
        if (sessionStorage.getItem(RELOADED) !== sig(cfg)) {
          sessionStorage.setItem(RELOADED, sig(cfg));
          location.reload();
        }
      } catch (e) { /* storage blocked: the new answers apply from now on */ }
    }
    firstUpdate = false;
  });

  // ---- YouTube: step down when a video cannot play --------------------------------------------
  // Error overlay for a video the server calls playable (private or blocked videos have another
  // playabilityStatus and never escalate).
  const codecFailure = () => {
    const p = player();
    if (!p) return false;
    if (!(p.classList.contains('ytp-error') || p.querySelector('.ytp-error'))) return false;
    try {
      const status = p.getPlayerResponse && p.getPlayerResponse().playabilityStatus.status;
      if (status && status !== 'OK') return false;
    } catch (e) { /* no player API: treat as a codec failure */ }
    return true;
  };

  let seenFailureFor = '';
  const check = () => {
    const id = videoId();
    if (!id || !cfg.active || document.visibilityState === 'hidden') return;
    if (!codecFailure()) { seenFailureFor = ''; return; }
    if (seenFailureFor !== id) { seenFailureFor = id; return; }   // must persist for two checks
    const tier = tierFor(id);
    if (tier >= maxTier()) return;
    const stored = readStore();
    if (!stored) return;                                           // storage blocked: would loop
    memory[id] = tier + 1;
    stored[id] = tier + 1;
    if (writeStore(stored)) location.reload();
  };

  if (YOUTUBE && (window.top === window || /\/embed\//.test(location.pathname))) setInterval(check, 1000);

  // tell the bridge we are listening (it answers with the current settings)
  window.dispatchEvent(new Event('codecswitch:hello'));
})();
