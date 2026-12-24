// Installs the Firefox package into a throwaway headless Firefox (WebDriver BiDi) and checks what
// a page is told about codecs, and that video files in an unticked codec are stopped.
// Run tools/build.py first. Needs ffmpeg and unzip.   Usage: node test/firefox.mjs [firefox]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json')));
const zip = path.join(root, `dist/video-codec-switcher-firefox-${version}.zip`);
const bin = process.argv[2] || '/usr/bin/firefox';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const work = fs.mkdtempSync('/tmp/vcs-ff-');
const media = path.join(work, 'media'), prof = path.join(work, 'profile'), unpacked = path.join(work, 'vp9-only');
fs.mkdirSync(media); fs.mkdirSync(prof);
const clip = (name, ...args) => execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=20', ...args, path.join(media, name)]);
clip('h264.mp4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p');
clip('vp9.webm', '-c:v', 'libvpx-vp9', '-b:v', '200k', '-deadline', 'realtime');
fs.writeFileSync(path.join(prof, 'user.js'), 'user_pref("media.autoplay.default", 0);\n');

// The settings cannot be set from outside (the popup's address is closed to automation), so the file
// checks use a copy of the package that has only VP9 ticked until settings are saved.
execFileSync('unzip', ['-q', zip, '-d', unpacked]);
const bridge = path.join(unpacked, 'bridge.js');
const unset = "const c = JSON.parse(last || 'null');";
const code = fs.readFileSync(bridge, 'utf8');
if (!code.includes(unset)) throw new Error('bridge.js changed: update the line this test replaces');
fs.writeFileSync(bridge, code.replace(unset, "const c = JSON.parse(last || 'null') || { video: ['vp9'] };"));

let cdn = '';
const serve = (q, r) => {
  const url = new URL(q.url, 'http://x');
  if (url.pathname.startsWith('/get/')) { r.writeHead(302, { location: cdn + path.basename(url.pathname) }); return r.end(); }
  const file = path.join(media, path.basename(url.pathname));
  if (!/\.(mp4|webm)$/.test(file)) {
    const v = url.searchParams.get('v');
    r.setHeader('content-type', 'text/html');
    return r.end(`<!doctype html><title>t</title>${v ? `<video src="${v}" autoplay muted loop></video>` : ''}`);
  }
  const data = fs.readFileSync(file);
  r.setHeader('content-type', file.endsWith('mp4') ? 'video/mp4' : 'video/webm');
  r.setHeader('accept-ranges', 'bytes');
  const m = /bytes=(\d*)-(\d*)/.exec(q.headers.range || '');
  if (!m) return r.end(data);
  const start = m[1] ? Number(m[1]) : Math.max(0, data.length - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
  r.writeHead(206, { 'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': end - start + 1 });
  r.end(data.subarray(start, end + 1));
};
const server = http.createServer(serve), other = http.createServer(serve);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
await new Promise((r) => other.listen(0, '127.0.0.1', r));
const site = `http://localhost:${server.address().port}/`;
cdn = `http://127.0.0.1:${other.address().port}/`;

const port = 9600 + Math.floor(Math.random() * 90);
const child = spawn(bin, ['--headless', '--no-remote', '--profile', prof, '--remote-debugging-port', String(port), 'about:blank'], { stdio: 'ignore' });
let failed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (wanted ${want})`}`);
};
try {
  let ws;
  for (let i = 0; i < 60 && !ws; i++) {
    await sleep(500);
    ws = await new Promise((res) => {
      const s = new WebSocket(`ws://127.0.0.1:${port}/session`);
      s.onopen = () => res(s); s.onerror = () => res(null);
    });
  }
  let id = 0; const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    pending.set(++id, (m) => (m.type === 'error' ? rej(new Error(`${method}: ${m.message}`)) : res(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('session.new', { capabilities: {} });
  const { extension } = await send('webExtension.install', { extensionData: { type: 'archivePath', path: zip } });
  await sleep(1000);
  const context = (await send('browsingContext.getTree', {})).contexts[0].context;
  const go = async (url, wait) => { await send('browsingContext.navigate', { context, url, wait: 'complete' }); await sleep(wait); };
  const js = async (expression) => {
    const r = await send('script.evaluate', { target: { context }, awaitPromise: true, expression });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return r.result.value;
  };

  await go(site, 800);
  expect('default: AV1 hidden', await js(`(async () => {
    const t = { av1: 'video/mp4; codecs="av01.0.08M.08"', vp9: 'video/webm; codecs="vp09.00.40.08"', h264: 'video/mp4; codecs="avc1.640028"' };
    const out = { mse: [], tag: [], mc: [] };
    for (const [k, v] of Object.entries(t)) {
      if (MediaSource.isTypeSupported(v)) out.mse.push(k);
      if (document.createElement('video').canPlayType(v)) out.tag.push(k);
      const d = await navigator.mediaCapabilities.decodingInfo({ type: 'media-source', video: { contentType: v, width: 1280, height: 720, bitrate: 3e6, framerate: 30 } });
      if (d.supported) out.mc.push(k);
    }
    return JSON.stringify(out);
  })()`), JSON.stringify({ mse: ['vp9', 'h264'], tag: ['vp9', 'h264'], mc: ['vp9', 'h264'] }));

  await send('webExtension.uninstall', { extension });
  await send('webExtension.install', { extensionData: { type: 'path', path: unpacked } });
  await sleep(1000);
  const playing = async (v) => { await go(`${site}?v=${encodeURIComponent(v)}`, 3000); return js(`!document.querySelector('video').paused`); };
  expect('H.264 file on the same server is stopped', await playing('/h264.mp4'), false);
  expect('on another server too', await playing(`${cdn}h264.mp4`), false);
  expect('also through a redirect', await playing('/get/h264.mp4'), false);
  expect('VP9 file on another server plays', await playing(`${cdn}vp9.webm`), true);
  const made = async (how) => {
    await go(site, 500);
    return js(`(async () => {
      const v = document.createElement('video'); v.muted = true; v.loop = true;
      if ('${how}' === 'blob') { document.body.append(v); v.src = URL.createObjectURL(await (await fetch('/h264.mp4')).blob()); }
      else { v.src = '${cdn}h264.mp4'; if ('${how}' !== 'detached') { const d = document.createElement('div'); document.body.append(d); d.attachShadow({ mode: '${how}' }).append(v); } }
      v.play().catch(() => {});
      await new Promise((r) => setTimeout(r, 2500));
      return !v.paused;
    })()`);
  };
  expect('a clip played from memory is stopped', await made('blob'), false);
  expect('a video in an open shadow root', await made('open'), false);
  expect('in a closed one', await made('closed'), false);
  expect('and one that is not on the page', await made('detached'), false);
  ws.close();
} finally {
  child.kill('SIGTERM'); await sleep(1500); fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }); server.close(); other.close();
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
