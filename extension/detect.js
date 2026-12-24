// Which video codec a file or HLS playlist holds, read from as few of its bytes as possible.
// Runs in the extension (the background for server files, the content script for blob: files), never
// in the page: a page's own requests cannot read most files a video player loads from another server.
(() => {
  'use strict';

  const HEAD = 131072;                  // bytes read from the start
  const MOOV = 16 * 1024 * 1024;        // most of an MP4 index ever read
  const FORMATS = { avc1: 'h264', avc3: 'h264', av01: 'av1', vp09: 'vp9', vp08: 'VP8', hvc1: 'HEVC', hev1: 'HEVC', dvh1: 'HEVC' };
  const STRINGS = [[/^av0?1(\.|$)/i, 'av1'], [/^vp0?9(\.|$)/i, 'vp9'], [/^avc[13](\.|$)/i, 'h264'], [/^vp0?8/i, 'VP8'], [/^(hvc1|hev1|dvh1)/i, 'HEVC']];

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

  // Up to `length` bytes from `start`, one character per byte; stops early once `enough` says so.
  const read = async (url, start, length, init, enough) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 20000);
    try {
      const resp = await fetch(url, Object.assign({}, init, { headers: { Range: `bytes=${start}-${start + length - 1}` }, signal: abort.signal }));
      // a server that ignores Range sends the file from the start
      if (!resp.ok || !resp.body || (start && resp.status !== 206)) return { text: '', url: resp.url, ok: resp.ok };
      const reader = resp.body.getReader();
      let text = '';
      while (text.length < length) {
        const { done, value } = await reader.read();
        if (done) break;
        const before = text.length;
        for (let i = 0; i < value.length; i += 8192) text += String.fromCharCode.apply(null, value.subarray(i, i + 8192));
        if (enough && enough(text.slice(Math.max(0, before - 4096)))) break;
      }
      return { text, url: resp.url || url, ok: true };
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  };

  // The index ("moov") of an MP4 can be megabytes long and follow all the media: hop from box to box to it.
  const codecInMp4 = async (url, head, init) => {
    const number = (t, at, bytes) => { let n = 0; for (let i = 0; i < bytes; i++) n = n * 256 + t.charCodeAt(at + i); return n; };
    let at = 0;
    for (let boxes = 0; boxes < 32; boxes++) {
      const header = at + 16 <= head.length ? head.substr(at, 16) : (await read(url, at, 16, init)).text;
      if (header.length < 8) return null;
      let size = number(header, 0, 4);
      if (size === 1) size = number(header, 8, 8);
      if (header.substr(4, 4) === 'moov') {
        const from = at < HEAD ? 0 : at;                // from the start also works without Range support
        const length = Math.min(size ? at - from + size : MOOV, MOOV);
        return codecInBytes((await read(url, from, length, init, codecInBytes)).text);
      }
      if (size < 8) return null;
      at += size;
    }
    return null;
  };

  // { codecs: ['h264'] } for a file or HLS playlist, or { codecs: [], reason } when they cannot be told:
  // 'refused' (the server did not hand it out), 'encrypted' or 'format' (nothing known in it)
  const result = (codecs, reason) => (codecs.length ? { codecs } : { codecs, reason });
  const detect = async (url, init, depth = 0) => {
    const { text: head, url: base, ok } = await read(url, 0, HEAD, init);
    if (!ok) return result([], 'refused');
    if (head.startsWith('#EXTM3U')) {
      const listed = [...head.matchAll(/CODECS="([^"]+)"/g)].flatMap((m) => m[1].split(','))
        .map((c) => (STRINGS.find(([re]) => re.test(c.trim())) || [])[1]).filter(Boolean);
      if (listed.length) return result([...new Set(listed)]);
      // no codecs named: look at the first variant, initialisation segment or segment
      const next = (head.match(/#EXT-X-MAP:[^\n]*URI="([^"]+)"/) || [])[1] ||
        head.split('\n').map((l) => l.trim()).find((l) => l && l[0] !== '#');
      const inner = next && depth < 2 ? await detect(new URL(next, base).href, init, depth + 1) : result([], 'format');
      return !inner.codecs.length && /#EXT-X-KEY:(?![^\n]*METHOD=NONE)/.test(head) ? result([], 'encrypted') : inner;
    }
    let codec = head.charCodeAt(0) === 0x47 ? codecInTs(head) : codecInBytes(head);
    if (!codec && head.substr(4, 4) === 'ftyp') codec = await codecInMp4(url, head, init);
    return result(codec ? [codec] : [], 'format');
  };

  globalThis.codecSwitchDetect = (url, init) => detect(url, init).catch(() => result([], 'refused'));
})();
