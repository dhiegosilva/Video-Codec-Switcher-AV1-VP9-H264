// Reads the codec of a video file for bridge.js, and shows the playing codec on the toolbar icon.
// Only this side of the extension may read a file on another server than the page's. The address comes from a video element that is already showing
// pictures from it, read by bridge.js; nothing is kept or sent anywhere else.
'use strict';
// Chromium runs this as a service worker, Firefox as a background script with detect.js listed first.
if (typeof importScripts === 'function') importScripts('detect.js', 'decoder.js');

const api = globalThis.browser || globalThis.chrome;
const known = new Map();     // url -> promise of { codecs, reason }

function probe(url, incognito) {
  let found = known.get(url);
  if (!found) {
    // the file again, as the player asked for it; a private window's video gets no cookies from here
    found = globalThis.codecSwitchDetect(url, { credentials: incognito ? 'omit' : 'include', cache: 'no-store' })
      .then((r) => { if (!r.codecs.length) known.delete(url); return r; });           // a failure may be tried again
    known.set(url, found);
    if (known.size > 100) known.delete(known.keys().next().value);
  }
  return found;
}

// ---- the toolbar badge ----------------------------------------------------------------------------
const tabs = new Map();      // tab id -> Map(frame id -> videos of that frame)
// three characters at most: the browser sets the badge's type size, a longer word covers the icon and is cut off
const SHORT = { av1: 'AV1', vp9: 'VP9', h264: '264' };
const COLOURS = { hw: '#188038', sw: '#b06000', blocked: '#c5221f', other: '#5f6368' };
const text = (key) => api.i18n.getMessage(key) || key;

async function paint(tabId) {
  const list = [...(tabs.get(tabId) || new Map()).values()].flat().filter((m) => m.w > 0);
  list.sort((a, b) => (b.state !== 'paused') - (a.state !== 'paused') || b.w * b.h - a.w * a.h);
  const m = list[0];
  let badge = '', colour = COLOURS.other, title = text('extName');
  if (m) {
    badge = SHORT[m.id] || (m.codec === 'HEVC' ? '265' : String(m.codec || '?').slice(0, 3));
    let how = '';
    if (SHORT[m.id]) {
      const fps = globalThis.codecSwitchFps(`${tabId} ${m.id} ${m.w}x${m.h}`, m.frames, m.time);
      const { hw } = await globalThis.codecSwitchDecoder(m.id, m.w, m.h, fps);
      colour = hw ? COLOURS.hw : COLOURS.sw;
      how = text(hw ? 'hardware' : 'software');
    }
    if (m.state === 'blocked') { colour = COLOURS.blocked; how = text('stateBlocked'); }
    title = [m.codec || text('codecUnknown'), `${m.w}\u00d7${m.h}`, how].filter(Boolean).join(' \u00b7 ');
  }
  try {
    await api.action.setBadgeBackgroundColor({ tabId, color: colour });
    if (api.action.setBadgeTextColor) await api.action.setBadgeTextColor({ tabId, color: '#ffffff' });
    await api.action.setBadgeText({ tabId, text: badge });
    await api.action.setTitle({ tabId, title });
  } catch (e) { /* the tab is gone */ }
}

api.tabs.onRemoved.addListener((tabId) => tabs.delete(tabId));
api.tabs.onUpdated.addListener((tabId, change) => { if (change.status === 'loading') tabs.delete(tabId); });

api.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || sender.id !== api.runtime.id) return false;
  if (msg.type === 'codecswitch:media' && sender.tab && Array.isArray(msg.items)) {
    const frames = tabs.get(sender.tab.id) || new Map();
    tabs.set(sender.tab.id, frames.set(sender.frameId, msg.badge ? msg.items : []));
    paint(sender.tab.id);
    return false;
  }
  if (msg.type !== 'codecswitch:probe' || !/^https?:\/\//i.test(msg.url)) return false;
  probe(msg.url, !!(sender.tab && sender.tab.incognito)).then(reply);
  return true;               // the answer follows
});
