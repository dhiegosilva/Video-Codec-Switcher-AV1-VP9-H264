// Video Codec Switcher AV1/VP9/H264
//
// Video sites ask the browser which codecs it can play and then stream one of those. This script
// answers those questions according to the order chosen in the popup (default: VP9, H.264, AV1).
// It patches MediaSource.isTypeSupported, HTMLMediaElement.canPlayType,
// navigator.mediaCapabilities.decodingInfo and, for DRM players, requestMediaKeySystemAccess.
// Audio is never touched.
//
// Unticked codecs are blocked everywhere, also when a site does not ask: MediaSource refuses a
// stream in that codec, and a video file in it is paused (its codec is read from the first bytes of
// the file or playlist, only when a codec is unticked or the popup lists the page's videos).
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

  // ---- blocking at playback: video files --------------------------------------------------------
  const origFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  const FORMATS = { avc1: 'h264', avc3: 'h264', av01: 'av1', vp09: 'vp9', vp08: 'VP8', hvc1: 'HEVC', hev1: 'HEVC', dvh1: 'HEVC' };

  // the codec named in an MP4 sample description or a WebM track entry
  const codecInBytes = (text) => {
    const webm = text.match(/V_(VP9|AV1|VP8|MPEG4\/ISO\/AVC|MPEGH)/);
    if (webm) return { VP9: 'vp9', AV1: 'av1', VP8: 'VP8', 'MPEG4/ISO/AVC': 'h264', MPEGH: 'HEVC' }[webm[1]];
    for (let i = text.indexOf('stsd'); i >= 0; i = text.indexOf('stsd', i + 4)) {
      let format = text.substr(i + 16, 4);
      if (format === 'encv') {                          // encrypted: the real format is in "frma"
        const f = text.indexOf('frma', i);
        format = f < 0 ? '' : text.substr(f + 4, 4);
      }
      if (FORMATS[format]) return FORMATS[format];
    }
    return null;
  };
  const readRange = async (url, range, limit) => {
    const abort = new AbortController();
    const resp = await origFetch(url, { headers: { Range: range }, signal: abort.signal });
    if (!resp.ok || !resp.body) return '';
    const reader = resp.body.getReader();
    let text = '';                                      // one character per byte
    while (text.length < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      for (let i = 0; i < value.length; i += 8192) text += String.fromCharCode.apply(null, value.subarray(i, i + 8192));
    }
    abort.abort();
    return text;
  };

  // the video stream type in the program map of an MPEG transport stream segment
  const codecInTs = (t) => {
    const byte = (i) => t.charCodeAt(i) & 255;
    let pmt = -1;
    for (let p = 0; p + 188 <= t.length && byte(p) === 0x47; p += 188) {
      const pid = ((byte(p + 1) & 31) << 8) | byte(p + 2);
      if (!(byte(p + 1) & 64) || (pid !== 0 && pid !== pmt)) continue;       // not the start of a table
      let i = p + 4 + (byte(p + 3) & 32 ? 1 + byte(p + 4) : 0);
      i += 1 + byte(i);                                                      // pointer field
      const end = Math.min(i + 3 + (((byte(i + 1) & 15) << 8) | byte(i + 2)) - 4, p + 188);
      if (pid === 0) { pmt = ((byte(i + 10) & 31) << 8) | byte(i + 11); continue; }
      for (let e = i + 12 + (((byte(i + 10) & 15) << 8) | byte(i + 11)); e + 5 <= end;
        e += 5 + (((byte(e + 3) & 15) << 8) | byte(e + 4))) {
        if (byte(e) === 0x1b) return 'h264';
        if (byte(e) === 0x24) return 'HEVC';
      }
    }
    return null;
  };

  // video codecs of a file or HLS playlist, e.g. ['h264']; empty when they cannot be told
  const codecsAt = async (url, depth) => {
    const head = await readRange(url, 'bytes=0-131071', 131072);
    if (head.startsWith('#EXTM3U')) {
      const listed = [...head.matchAll(/CODECS="([^"]+)"/g)].flatMap((m) => m[1].split(','))
        .map((c) => videoCodecIn(`video/mp4; codecs="${c.trim()}"`)).filter(Boolean)
        .map((v) => (v.k ? v.k.id : nameOf(v.c)));
      if (listed.length) return [...new Set(listed)];
      // no codecs named: look at the first variant, initialisation segment or segment
      const next = (head.match(/#EXT-X-MAP:[^\n]*URI="([^"]+)"/) || [])[1] ||
        head.split('\n').map((l) => l.trim()).find((l) => l && l[0] !== '#');
      return next && depth < 2 ? codecsAt(new URL(next, url).href, depth + 1) : [];
    }
    let codec = head.charCodeAt(0) === 0x47 ? codecInTs(head) : codecInBytes(head);
    // the index of some MP4 files is at their end
    if (!codec && head.slice(4, 8) === 'ftyp') codec = codecInBytes(await readRange(url, 'bytes=-524288', 524288));
    return codec ? [codec] : [];
  };

  const files = new Map();            // url -> { codecs: [], done }
  const fileCodecs = (url) => {
    let f = files.get(url);
    if (!f) {
      f = { codecs: [] };
      f.done = (async () => {
        if (origFetch && /^(https?|blob):/.test(url)) f.codecs = await codecsAt(url, 0);
      })().catch(() => {});                             // cross-origin without permission: unknown
      files.set(url, f);
    }
    return f;
  };

  // ---- the page's videos ------------------------------------------------------------------------
  const seen = new Set();             // video elements (also those inside shadow roots that played)
  const stopped = new WeakMap();      // video element -> url it was stopped for
  // a file from a server, or one the page downloaded and plays from memory (blob:, not a stream)
  const isFile = (v) => {
    const src = v.currentSrc || '';
    return /^https?:/.test(src) || (/^blob:/.test(src) && !sourceUrls.has(src) && !v.srcObject);
  };
  const enforce = (v) => {
    if (!cfg.active || cfg.video.length === IDS.length || !isFile(v)) return;
    const url = v.currentSrc;
    const f = fileCodecs(url);
    f.done.then(() => {
      // a playlist with several codecs is only stopped when none of them may play
      if (v.currentSrc !== url || !f.codecs.length || !f.codecs.every((c) => IDS.includes(c) && unticked(c))) return;
      stopped.set(v, url);
      v.pause();
      report(f.codecs[0]);
    });
  };
  const track = (v) => {
    if (!(v instanceof HTMLVideoElement)) return;
    seen.add(v);
    enforce(v);
  };
  ['loadedmetadata', 'play', 'playing'].forEach((name) => {
    document.addEventListener(name, (ev) => track(ev.target), true);
  });
  if (proto && typeof proto.play === 'function') {
    const orig = proto.play;
    proto.play = function () {
      if (this instanceof HTMLVideoElement && !seen.has(this)) {
        seen.add(this);
        ['loadedmetadata', 'play', 'playing'].forEach((n) => this.addEventListener(n, () => enforce(this)));
      }
      return orig.call(this);
    };
  }

  const describe = (v) => {
    const src = v.currentSrc || '';
    const source = v.srcObject && sources.has(v.srcObject) ? v.srcObject : sourceUrls.get(src);
    if (!src && !v.srcObject) return null;
    const item = { kind: 'file', codec: '', id: null, w: v.videoWidth, h: v.videoHeight, state: v.paused ? 'paused' : 'playing', dropped: 0 };
    if (!isFile(v)) {
      item.kind = 'stream';
      const info = source && sources.get(source);
      if (info) { item.codec = info.codec; item.id = info.id; if (info.blocked) item.state = 'blocked'; }
    } else {
      const { codecs } = fileCodecs(src);
      if (codecs.length === 1 && IDS.includes(codecs[0])) item.id = codecs[0];
      item.codec = codecs.map((c) => NAMES[c] || c).join(' / ');
      if (stopped.get(v) === src && v.paused) item.state = 'blocked';
    }
    try { item.dropped = v.getVideoPlaybackQuality().droppedVideoFrames; } catch (e) { /* not there */ }
    return item;
  };

  window.addEventListener('codecswitch:report', () => {
    document.querySelectorAll('video').forEach((v) => seen.add(v));
    const items = [];
    seen.forEach((v) => {
      if (!v.isConnected && v.paused) { seen.delete(v); return; }
      const item = describe(v);
      if (item) items.push(item);
    });
    items.sort((a, b) => (b.state !== 'paused') - (a.state !== 'paused') || b.w * b.h - a.w * a.h);
    window.dispatchEvent(new CustomEvent('codecswitch:media', { detail: JSON.stringify(items.slice(0, 4)) }));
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
    if (changed) document.querySelectorAll('video').forEach(track);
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
