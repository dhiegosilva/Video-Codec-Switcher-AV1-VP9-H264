// End-to-end check in a throwaway headless Brave/Chromium profile.
// Usage: node test/test.mjs [browser]     (default /opt/brave-bin/brave; NO_YOUTUBE=1 skips the live test)
// SHOTS=<dir> also saves popup screenshots there.
import { spawn } from 'node:child_process';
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

const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>t</title>'); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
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
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
