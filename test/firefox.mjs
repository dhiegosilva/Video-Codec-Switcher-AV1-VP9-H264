// Installs the Firefox package into a throwaway headless Firefox (WebDriver BiDi) and checks what
// a page is told about codecs. Run tools/build.py first.   Usage: node test/firefox.mjs [firefox]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json')));
const zip = path.join(root, `dist/video-codec-switcher-firefox-${version}.zip`);
const bin = process.argv[2] || '/usr/bin/firefox';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>t</title>'); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const site = `http://localhost:${server.address().port}/`;

const prof = fs.mkdtempSync('/tmp/vcs-ff-');
const port = 9600 + Math.floor(Math.random() * 90);
const child = spawn(bin, ['--headless', '--no-remote', '--profile', prof, '--remote-debugging-port', String(port), 'about:blank'], { stdio: 'ignore' });
let failed = 0;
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
  await send('webExtension.install', { extensionData: { type: 'archivePath', path: zip } });
  await sleep(1000);
  const context = (await send('browsingContext.getTree', {})).contexts[0].context;
  await send('browsingContext.navigate', { context, url: site, wait: 'complete' });
  await sleep(800);
  const r = await send('script.evaluate', {
    target: { context }, awaitPromise: true,
    expression: `(async () => {
      const t = { av1: 'video/mp4; codecs="av01.0.08M.08"', vp9: 'video/webm; codecs="vp09.00.40.08"', h264: 'video/mp4; codecs="avc1.640028"' };
      const out = { mse: [], tag: [], mc: [] };
      for (const [k, v] of Object.entries(t)) {
        if (MediaSource.isTypeSupported(v)) out.mse.push(k);
        if (document.createElement('video').canPlayType(v)) out.tag.push(k);
        const d = await navigator.mediaCapabilities.decodingInfo({ type: 'media-source', video: { contentType: v, width: 1280, height: 720, bitrate: 3e6, framerate: 30 } });
        if (d.supported) out.mc.push(k);
      }
      return JSON.stringify(out);
    })()`,
  });
  const got = r.result?.value;
  const want = JSON.stringify({ mse: ['vp9', 'h264'], tag: ['vp9', 'h264'], mc: ['vp9', 'h264'] });
  failed = got === want ? 0 : 1;
  console.log(`${failed ? 'FAIL' : 'ok  '} Firefox default: AV1 hidden: ${got}`);
  ws.close();
} finally {
  child.kill('SIGTERM'); await sleep(1500); fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 }); server.close();
}
process.exit(failed);
