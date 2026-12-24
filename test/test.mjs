// End-to-end check in a throwaway headless Brave/Chromium profile.
// Usage: node test/test.mjs [browser]     (default /opt/brave-bin/brave; NO_YOUTUBE=1 skips the live test)
// SHOTS=<dir> also saves popup screenshots there.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ext = path.join(root, 'extension');
const bin = process.argv[2] || '/opt/brave-bin/brave';
const extId = [...crypto.createHash('sha256').update(ext).digest('hex').slice(0, 32)]
  .map((c) => 'abcdefghijklmnop'[parseInt(c, 16)]).join('');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// two short clips to play (made with ffmpeg), served with range requests like a video host
const media = fs.mkdtempSync('/tmp/vcs-media-');
const clip = (name, ...args) => execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=20', ...args, path.join(media, name)]);
clip('h264.mp4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p');                                  // index at the end
clip('h264-fast.mp4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart');   // index at the start
// HLS as some sites use it: a master playlist that names the codec, and one that does not
clip('plain.m3u8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '60', '-hls_time', '2', '-hls_playlist_type', 'vod');
fs.writeFileSync(path.join(media, 'master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=300000,CODECS="avc1.64001e"\nplain.m3u8\n');
clip('vp9.webm', '-c:v', 'libvpx-vp9', '-b:v', '200k', '-deadline', 'realtime');
// a long video: its index (at the end) is larger than the pieces read from the start and the end
execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=32x32:rate=60:duration=3600', '-c:v', 'libx264',
  '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(media, 'long.mp4')]);
// encrypted HLS whose playlist names no codec
fs.writeFileSync(path.join(media, 'enc.key'), crypto.randomBytes(16));
fs.writeFileSync(path.join(media, 'keyinfo'), `enc.key\n${path.join(media, 'enc.key')}\n`);
clip('enc.m3u8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '60', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_key_info_file',
  path.join(media, 'keyinfo'), '-hls_segment_filename', path.join(media, 'enc%d.ts'));
// a stream built inside a web worker, where the page script cannot look
const WORKER = `<!doctype html><title>t</title><video autoplay muted></video><script>
  const w = new Worker(URL.createObjectURL(new Blob([\`const ms = new MediaSource(); postMessage(ms.handle, [ms.handle]);\`])));
  w.onmessage = (e) => { document.querySelector('video').srcObject = e.data; };
</script>`;
let cdn = '';
const serve = (q, r) => {
  const url = new URL(q.url, 'http://x');
  // as video hosts do: an address on the site that forwards to the file on another server
  if (url.pathname.startsWith('/get/')) { r.writeHead(302, { location: cdn + path.basename(url.pathname) }); return r.end(); }
  const file = path.join(media, path.basename(url.pathname));
  if (url.pathname === '/worker.html') { r.setHeader('content-type', 'text/html'); return r.end(WORKER); }
  // a host that hands the file to the video element only
  if (url.pathname.startsWith('/deny/') && q.headers['sec-fetch-dest'] !== 'video') { r.writeHead(403); return r.end(); }
  if (!/\.(mp4|webm|m3u8|ts|key)$/.test(file)) {
    const v = url.searchParams.get('v');
    r.setHeader('content-type', 'text/html');
    const src = v && (/^(http|\/get\/|\/deny\/)/.test(v) ? v : `/${path.basename(v)}`);
    return r.end(`<!doctype html><title>t</title>${v ? `<video src="${src}" autoplay muted loop></video>` : ''}`);
  }
  const data = fs.readFileSync(file);
  r.setHeader('content-type', { mp4: 'video/mp4', webm: 'video/webm', m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t', key: 'application/octet-stream' }[file.split('.').pop()]);
  r.setHeader('accept-ranges', 'bytes');
  const m = /bytes=(\d*)-(\d*)/.exec(q.headers.range || '');
  if (!m) return r.end(data);
  const start = m[1] ? Number(m[1]) : Math.max(0, data.length - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
  r.writeHead(206, { 'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': end - start + 1 });
  r.end(data.subarray(start, end + 1));
};
const server = http.createServer(serve);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
// another origin that sends no CORS headers: its files play, but a page's script may not read them
const other = http.createServer(serve);
await new Promise((r) => other.listen(0, '127.0.0.1', r));
cdn = `http://127.0.0.1:${other.address().port}/`;
const site = `http://localhost:${server.address().port}/`;

let failed = 0;
const expect = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (wanted ${JSON.stringify(want)})`}`);
};

async function browser(lang, run) {
  const prof = fs.mkdtempSync('/tmp/vcs-test-');
  const port = 9500 + Math.floor(Math.random() * 90);
  const child = spawn(bin, ['--headless=new', '--mute-audio', '--autoplay-policy=no-user-gesture-required', `--user-data-dir=${prof}`,
    `--remote-debugging-port=${port}`, `--load-extension=${ext}`, `--lang=${lang}`, ...(process.env.FLAGS || '').split(' ').filter(Boolean), 'about:blank'],
    { stdio: 'ignore', env: { ...process.env, LANGUAGE: lang } });
  const list = async () => (await fetch(`http://127.0.0.1:${port}/json`)).json();
  try {
    for (let i = 0; i < 40; i++) { try { await list(); break; } catch { await sleep(300); } }
    await sleep(800);
    const info = (await list()).find((x) => x.type === 'page');
    const ws = new WebSocket(info.webSocketDebuggerUrl);
    await new Promise((a, b) => { ws.onopen = a; ws.onerror = b; });
    let id = 0; const pending = new Map(); const errors = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description);
      if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    };
    const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    await send('Runtime.enable'); await send('Page.enable');
    const go = async (url, wait = 900) => { await send('Page.navigate', { url }); await sleep(wait); };
    const js = async (expression) => {
      const m = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (m.result.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description);
      return m.result.result.value;
    };
    await run({ go, js, send, errors });
    ws.close();
  } finally {
    child.kill('SIGTERM'); await sleep(900); fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 });
  }
}

const PROBE = `(async () => {
  const t = { av1: 'video/mp4; codecs="av01.0.08M.08"', vp9: 'video/webm; codecs="vp09.00.40.08"', h264: 'video/mp4; codecs="avc1.640028"' };
  const out = { mse: [], tag: [], mc: [] };
  for (const [k, v] of Object.entries(t)) {
    if (MediaSource.isTypeSupported(v)) out.mse.push(k);
    if (document.createElement('video').canPlayType(v)) out.tag.push(k);
    const r = await navigator.mediaCapabilities.decodingInfo({ type: 'media-source', video: { contentType: v, width: 1280, height: 720, bitrate: 3e6, framerate: 30 } });
    if (r.supported) out.mc.push(k);
  }
  return out;
})()`;
const all = (a) => ({ mse: a, tag: a, mc: a });
const popup = `chrome-extension://${extId}/popup.html`;
const shots = process.env.SHOTS;

await browser('en', async ({ go, js, send, errors }) => {
  const setConfig = async (c) => { await go(popup); await js(`chrome.storage.local.set({config: ${JSON.stringify(c)}})`); };
  const probe = async () => { await go(site); await go(site + '?again'); return js(PROBE); };

  await go(popup, 1500);
  expect('popup lists three codecs', await js(`document.querySelectorAll('#video-list li').length`), 3);
  expect('popup is translated', await js(`document.querySelector('[data-i18n=videoTitle]').textContent`), 'Video codec priority');

  expect('default: AV1 hidden', await probe(), all(['vp9', 'h264']));
  await setConfig({ video: ['h264', 'vp9', 'av1'], quality: true });
  expect('H.264 first', await probe(), all(['h264']));
  await setConfig({ video: ['av1', 'vp9', 'h264'], quality: true });
  expect('AV1 first keeps H.264', await probe(), all(['av1', 'h264']));
  await setConfig({ video: ['vp9'], quality: true });
  expect('only VP9 ticked', await probe(), all(['vp9']));
  await setConfig({ video: ['h264'], quality: true, off: ['localhost'] });
  expect('switched off for this site', await probe(), all(['av1', 'vp9', 'h264']));
  expect('site list not left in the page', await js(`(localStorage.getItem('codecswitch.cfg') || '').includes('localhost')`), false);

  // own settings for one site
  await setConfig({ video: ['h264', 'vp9', 'av1'], quality: true, sites: { localhost: { video: ['vp9'] } } });
  expect('own settings for this site', await probe(), all(['vp9']));
  expect('other sites not left in the page', await js(`(localStorage.getItem('codecswitch.cfg') || '').includes('sites')`), false);

  // an unticked codec is refused also when the page does not ask first
  const BUFFERS = `(async () => {
    const ms = new MediaSource(); const v = document.createElement('video'); v.src = URL.createObjectURL(ms);
    await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    return ['video/mp4; codecs="avc1.640028"', 'video/webm; codecs="vp09.00.40.08"', 'audio/mp4; codecs="mp4a.40.2"'].map((t) => {
      try { ms.addSourceBuffer(t); return 'ok'; } catch (e) { return e.name; }
    });
  })()`;
  await setConfig({ video: ['vp9', 'av1'], quality: true }); await go(site); await go(site + '?b');
  expect('stream in an unticked codec is refused', await js(BUFFERS), ['NotSupportedError', 'ok', 'ok']);
  expect('the page says why', await js(`/H\\.264/.test(document.body.textContent)`), true);

  // video files
  const playing = async (name) => { await go(`${site}?v=${name}`, 2500); return js(`!document.querySelector('video').paused`); };
  expect('H.264 file is stopped when H.264 is unticked', await playing('h264-fast.mp4'), false);
  await js(`document.querySelector('video').play()`); await sleep(600);
  expect('and stays stopped', await js(`document.querySelector('video').paused`), true);
  expect('also with the index at the end', await playing('h264.mp4'), false);
  expect('HLS playlist naming H.264 is stopped', await playing('master.m3u8'), false);
  expect('HLS playlist without codec names too', await playing('plain.m3u8'), false);
  expect('VP9 file plays', await playing('vp9.webm'), true);
  await setConfig({ video: ['h264'], quality: true });
  expect('VP9 file is stopped when VP9 is unticked', await playing('vp9.webm'), false);
  expect('H.264 file plays', await playing('h264-fast.mp4'), true);
  await setConfig({ video: ['vp9'], quality: true, off: ['localhost'] });
  expect('HLS plays while H.264 is ticked', await playing('plain.m3u8'), true);
  // a clip the page downloads first and plays from memory, as hover previews do
  const blob = async () => {
    await go(site);
    return js(`(async () => {
      const v = document.createElement('video'); v.muted = true; v.loop = true; document.body.append(v);
      v.src = URL.createObjectURL(await (await fetch('/h264-fast.mp4')).blob());
      v.play().catch(() => {});
      await new Promise((r) => setTimeout(r, 1500));
      return !v.paused;
    })()`);
  };
  expect('a clip played from memory plays while H.264 is ticked', await blob(), true);
  await setConfig({ video: ['vp9'], quality: true });
  expect('and is stopped when H.264 is unticked', await blob(), false);

  // files on another server, which the page's own scripts may not read
  await setConfig({ video: ['vp9'], quality: true });
  expect('file on another server is stopped', await playing(encodeURIComponent(`${cdn}h264-fast.mp4`)), false);
  expect('also through a redirect', await playing(encodeURIComponent('/get/h264-fast.mp4')), false);
  expect('HLS on another server is stopped', await playing(encodeURIComponent(`${cdn}plain.m3u8`)), false);
  expect('VP9 on another server plays', await playing(encodeURIComponent(`${cdn}vp9.webm`)), true);
  expect('a long video with its large index at the end is stopped', await playing(encodeURIComponent(`${cdn}long.mp4`)), false);
  // videos the extension's document listeners cannot hear
  const hidden = async (place) => {
    await go(site);
    return js(`(async () => {
      const v = document.createElement('video'); v.muted = true; v.loop = true; v.src = '${cdn}h264-fast.mp4';
      const mode = '${place}';
      if (mode !== 'detached') { const d = document.createElement('div'); document.body.append(d); d.attachShadow({ mode }).append(v); }
      v.play().catch(() => {});
      await new Promise((r) => setTimeout(r, 2000));
      return !v.paused;
    })()`);
  };
  expect('a video in an open shadow root is stopped', await hidden('open'), false);
  expect('in a closed one too', await hidden('closed'), false);
  expect('and one that is not on the page', await hidden('detached'), false);
  // the page hands over no address and gets no answer
  expect('the page cannot see what was read', await js(`(async () => {
    const got = [];
    ['codecswitch:media', 'codecswitch:video'].forEach((n) => addEventListener(n, (e) => got.push(String(e.detail))));
    await new Promise((r) => setTimeout(r, 800));
    return got.join('').includes('h264');
  })()`), false);

  // DRM players (Netflix and others) ask the decryption module
  const DRM = `navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{ initDataTypes: ['cenc'], videoCapabilities: [
      { contentType: 'video/mp4; codecs="avc1.640028"' }, { contentType: 'video/webm; codecs="vp09.00.40.08"' }] }])
    .then((a) => a.getConfiguration().videoCapabilities.map((v) => v.contentType.split('"')[1].slice(0, 4))).catch((e) => e.name)`;
  expect('DRM check offers only the ticked codec', await js(DRM), ['vp09']);
  await setConfig({ video: ['av1'], quality: true }); await go(site); await go(site + '?c');
  expect('DRM check with nothing ticked that the player has', await js(DRM), 'NotSupportedError');
  await setConfig({ video: ['vp9'], quality: true, off: ['localhost'] });
  expect('nothing is blocked on a site switched off', await playing('h264-fast.mp4'), true);
  await go(popup); await js(`chrome.storage.local.remove('config')`);
  await go(popup); await js(`chrome.storage.local.remove('config')`);

  // the popup asks the tab which site it shows (the "Active on ..." switch)
  await go(popup);
  expect('no site row on a page without a site', await js(`getComputedStyle(document.getElementById('site')).display`), 'none');
  await send('Target.createTarget', { url: site });
  await sleep(1200);
  await go(popup);
  expect('the page answers with its host', await js(`(async () => {
    for (const t of await chrome.tabs.query({})) {
      try { return (await chrome.tabs.sendMessage(t.id, { type: 'codecswitch:host' }, { frameId: 0 })).host; } catch (e) { /* next */ }
    }
    return '';
  })()`), 'localhost');

  // the popup lists the tab's videos (here the popup is itself a tab, so tell it which tab to show)
  const { result: { targetId } } = await send('Target.createTarget', { url: `${site}?v=h264.mp4` });
  await sleep(1500);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.pathname === '/popup.html') {
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async (q) => {
      if (!q.active) return query(q);
      const found = [];
      for (const t of await query({})) {
        try { await chrome.tabs.sendMessage(t.id, { type: 'codecswitch:host' }, { frameId: 0 }); found.push(t); } catch (e) { /* no page script */ }
      }
      return found.slice(-1);
    };
  }` });
  await go(popup, 3500);
  const row = await js(`document.querySelector('#media li')?.textContent || ''`);
  expect('popup lists the playing video with its codec', /^H\.264.*640.*360/.test(row), true);
  console.log('     row:', JSON.stringify(row));
  if (shots) {
    await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, 'popup-tab.png'), Buffer.from(r.result.data, 'base64'));
    await send('Emulation.clearDeviceMetricsOverride');
  }
  const pick = (v) => js(`(async () => { const s = document.getElementById('site-mode'); s.value = '${v}'; s.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 300)); return (await chrome.storage.local.get('config')).config; })()`);
  let c = await pick('own');
  expect('site gets own settings', Object.keys(c.sites), ['localhost']);
  await js(`document.querySelectorAll('#video-list input')[0].click()`); await sleep(300);
  c = (await js(`chrome.storage.local.get('config')`)).config;
  expect('unticking there leaves the general settings', [c.video, c.sites.localhost.video], [['vp9', 'h264', 'av1'], ['h264', 'av1']]);
  c = await pick('off');
  expect('site off', c.off, ['localhost']);
  c = await pick('default');
  expect('back to general settings', [c.off, c.sites], [[], {}]);
  await js(`document.getElementById('sync').click()`); await sleep(600);
  expect('sync copies the settings to the account storage', await js(`chrome.storage.sync.get('config').then((r) => r.config?.video)`), ['vp9', 'h264', 'av1']);
  await js(`chrome.storage.sync.set({ config: { video: ['h264'] } })`); await sleep(300);
  expect('synced settings reach pages', await probe(), all(['h264']));
  await go(popup); await js(`Promise.all([chrome.storage.local.clear(), chrome.storage.sync.clear()])`);
  await send('Target.closeTarget', { targetId });

  // the popup names the codec of a file on another server
  await go(popup); await js(`chrome.storage.local.set({config: {video: ['vp9', 'h264', 'av1'], quality: true}})`);
  const { result: { targetId: far } } = await send('Target.createTarget', { url: `${site}?v=${encodeURIComponent('/get/long.mp4')}` });
  await sleep(1500);
  await go(popup, 3500);
  const farRow = await js(`document.querySelector('#media li')?.textContent || ''`);
  expect('popup names the codec of a file on another server', /^H\.264.*32.*32/.test(farRow), true);
  console.log('     row:', JSON.stringify(farRow));
  await send('Target.closeTarget', { targetId: far });

  // why a codec is unknown
  await go(popup); await js(`chrome.storage.local.set({config: {video: ['vp9', 'h264', 'av1'], quality: true}})`);
  const inTab = async (url, run) => {
    const { result: { targetId: tab } } = await send('Target.createTarget', { url });
    await sleep(2000);
    await go(popup, 3500);
    const out = await run();
    await send('Target.closeTarget', { targetId: tab });
    return out;
  };
  const why = (url) => inTab(url, () => js(`document.querySelector('#media .why')?.textContent || document.querySelector('#media li')?.textContent || ''`));
  expect('a server that refuses the file is named', await why(`${site}?v=${encodeURIComponent('/deny/h264-fast.mp4')}`), 'The video server would not let the file be read.');
  expect('an encrypted stream is named', await why(`${site}?v=enc.m3u8`), 'The stream is encrypted.');
  expect('a stream built in a worker is named', await why(`${site}worker.html`), 'The page builds this stream in a background worker, out of reach.');

  // the toolbar badge
  const badges = () => js(`(async () => {
    const all = await Promise.all((await chrome.tabs.query({})).map(async (t) => [await chrome.action.getBadgeText({ tabId: t.id }), await chrome.action.getTitle({ tabId: t.id })]));
    return all.filter(([text]) => text);
  })()`);
  let seen = await inTab(`${site}?v=h264-fast.mp4`, badges);
  expect('badge shows the playing codec', seen.map((b) => b[0]), ['264']);
  expect('its title says size and decoder', /^H\.264 \u00b7 640\u00d7360 \u00b7 (hardware|software)$/.test(seen[0]?.[1] || ''), true);
  expect('badge for a file on another server', (await inTab(`${site}?v=${encodeURIComponent(`${cdn}vp9.webm`)}`, badges)).map((b) => b[0]), ['VP9']);
  await js(`chrome.storage.local.set({config: {video: ['vp9', 'h264', 'av1'], badge: false}})`);
  expect('badge switched off', await inTab(`${site}?v=h264-fast.mp4`, badges), []);

  // the offer to switch codec, for a software-decoded stream that drops frames
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.pathname === '/popup.html') {
    const add = chrome.runtime.onMessage.addListener.bind(chrome.runtime.onMessage);
    chrome.runtime.onMessage.addListener = (f) => { window.deliver = f; add(f); };
  }` });
  const { result: { targetId: plain } } = await send('Target.createTarget', { url: site });
  await sleep(1200);
  await go(popup, 2000);
  const button = await js(`(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    deliver({ type: 'codecswitch:media', items: [{ kind: 'stream', codec: 'AV1', id: 'av1', state: 'playing', w: 1920, h: 1080, dropped: 500, frames: 1000, time: 10 }] },
      { tab: { id: tab.id }, frameId: 0 });
    await new Promise((r) => setTimeout(r, 800));
    return document.querySelector('#media .fix')?.textContent || '';
  })()`);
  expect('offers a codec that suits the device better', button, 'Dropping frames? Use H.264 (AVC) on this site');
  await js(`document.querySelector('#media .fix').click()`); await sleep(600);
  expect('and sets it for this site only', await js(`chrome.storage.local.get('config').then((r) => [r.config.video[0], r.config.sites.localhost.video[0]])`), ['vp9', 'h264']);
  await send('Target.closeTarget', { targetId: plain });
  await go(popup); await js(`chrome.storage.local.clear()`);

  if (!process.env.NO_YOUTUBE) {
    await go('https://www.youtube.com/watch?v=aqz-KE-bpKQ', 9000);
    await js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /accept all|alle akzeptieren|reject all/i.test(x.textContent)); if (b) b.click(); })()`);
    await sleep(3000);
    await js(`(() => { const p = document.getElementById('movie_player'); p && p.playVideo && p.playVideo(); })()`);
    await sleep(6000);
    const codec = await js(`document.getElementById('movie_player')?.getStatsForNerds?.().codecs || ''`);
    expect('YouTube streams VP9', /vp0?9/.test(codec), true);
    console.log('     codecs:', codec);
  }
  expect('no page errors from our scripts', errors.filter((e) => /chrome-extension:/.test(e || '')), []);
});

for (const lang of shots ? ['en', 'de', 'ar', 'ja'] : []) {
  await browser(lang, async ({ go, js, send }) => {
    await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 640, deviceScaleFactor: 1, mobile: false });
    await go(popup, 1500);
    const h = await js(`document.body.scrollHeight`);
    await send('Emulation.setDeviceMetricsOverride', { width: 400, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `popup-${lang}.png`), Buffer.from(r.result.data, 'base64'));
    console.log('shot', lang, h, await js(`document.querySelector('h2').textContent`));
  });
}

server.close();
other.close();
fs.rmSync(media, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
