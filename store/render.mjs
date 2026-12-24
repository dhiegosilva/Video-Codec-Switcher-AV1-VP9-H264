// Renders store/src/*.html to store/assets and extension/icons using headless Brave/Chromium.
// Usage: node render.mjs [path-to-browser]   (default /opt/brave-bin/brave)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const bin = process.argv[2] || '/opt/brave-bin/brave';
const jobs = [
  { src: 'icon.html#store', out: '../extension/icons/icon128.png', w: 128, h: 128, scale: 1, transparent: true },
  { src: 'icon.html', out: '../extension/icons/icon48.png', w: 128, h: 128, scale: 48 / 128, transparent: true },
  { src: 'icon.html', out: '../extension/icons/icon16.png', w: 128, h: 128, scale: 16 / 128, transparent: true },
  { src: 'icon.html#store', out: 'assets/edge-logo-300x300.png', w: 128, h: 128, scale: 300 / 128, transparent: true },
  { src: 'promo-small.html', out: 'assets/promo-small-440x280.jpg', w: 440, h: 280, jpeg: true },
  { src: 'screenshot-1.html', out: 'assets/screenshot-1-1280x800.jpg', w: 1280, h: 800, jpeg: true },
  { src: 'screenshot-2.html', out: 'assets/screenshot-2-1280x800.jpg', w: 1280, h: 800, jpeg: true },
  { src: 'screenshot-4.html', out: 'assets/screenshot-3-1280x800.jpg', w: 1280, h: 800, jpeg: true },
  { src: 'screenshot-3.html', out: 'assets/screenshot-4-1280x800.jpg', w: 1280, h: 800, jpeg: true },
];
const port = 9400 + Math.floor(Math.random() * 90);
const prof = fs.mkdtempSync('/tmp/render-prof-');
const child = spawn(bin, ['--headless=new', '--no-sandbox', `--user-data-dir=${prof}`, `--remote-debugging-port=${port}`, '--hide-scrollbars', '--force-color-profile=srgb', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const j = async p => (await fetch(`http://127.0.0.1:${port}${p}`)).json();
class S { constructor(u){this.u=u;this.id=0;this.p=new Map();}
  async open(){this.ws=new WebSocket(this.u);await new Promise((a,b)=>{this.ws.onopen=a;this.ws.onerror=b});
    this.ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&this.p.has(m.id)){const{a,b}=this.p.get(m.id);this.p.delete(m.id);m.error?b(new Error(JSON.stringify(m.error))):a(m.result)}};return this}
  send(method,params={}){const id=++this.id;return new Promise((a,b)=>{this.p.set(id,{a,b});this.ws.send(JSON.stringify({id,method,params}))})} }
try {
  let v; for (let i = 0; i < 40; i++) { try { v = await j('/json/version'); break; } catch { await sleep(300); } }
  const b = await new S(v.webSocketDebuggerUrl).open();
  for (const job of jobs) {
    const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' });
    await sleep(400);
    const t = (await j('/json')).find(x => x.id === targetId);
    const s = await new S(t.webSocketDebuggerUrl).open();
    await s.send('Page.enable');
    await s.send('Emulation.setDeviceMetricsOverride', { width: job.w, height: job.h, deviceScaleFactor: job.scale || 1, mobile: false });
    if (job.transparent) await s.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await s.send('Page.navigate', { url: 'file://' + path.join(here, 'src', job.src) });
    await sleep(900);
    const shot = await s.send('Page.captureScreenshot', job.jpeg ? { format: 'jpeg', quality: 95 } : { format: 'png', fromSurface: true });
    const outPath = path.join(here, job.out); fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
    console.log('wrote', job.out);
    s.ws.close(); await b.send('Target.closeTarget', { targetId });
  }
} finally { child.kill('SIGTERM'); await sleep(800); fs.rmSync(prof, { recursive: true, force: true }); }
process.exit(0);
