// Can the graphics chip decode this video? Asked with the codec level that the video's own size and
// frame rate need, so a 4K60 stream is not judged by what the chip does at 1080p. For the popup and
// the toolbar badge.
(() => {
  'use strict';
  // [largest picture, level below 45 fps, level above] in each codec's own notation
  const LEVELS = [
    [2228224, { av1: ['08', '09'], vp9: ['40', '41'], h264: ['28', '2A'] }],     // up to 1080p
    [8912896, { av1: ['12', '13'], vp9: ['50', '51'], h264: ['33', '34'] }],     // up to 4K
    [Infinity, { av1: ['16', '17'], vp9: ['60', '61'], h264: ['3C', '3D'] }],    // 8K
  ];
  const MIME = {
    av1: (l) => `video/mp4; codecs="av01.0.${l}M.08"`,
    vp9: (l) => `video/webm; codecs="vp09.00.${l}.08"`,
    h264: (l) => `video/mp4; codecs="avc1.6400${l}"`,
  };
  const known = new Map();

  // { supported, hw } for 'av1', 'vp9' or 'h264'
  globalThis.codecSwitchDecoder = (id, width, height, fps) => {
    const w = width || 1920, h = height || 1080, fast = fps > 45;
    const key = `${id} ${w}x${h} ${fast}`;
    let answer = known.get(key);
    if (!answer) {
      const level = LEVELS.find(([most]) => w * h <= most)[1][id][fast ? 1 : 0];
      const rate = fast ? 60 : 30;
      answer = navigator.mediaCapabilities.decodingInfo({
        type: 'media-source',
        video: { contentType: MIME[id](level), width: w, height: h, framerate: rate, bitrate: Math.round(6e6 * (w * h) / 2073600 * rate / 30) || 1e5 },
      }).then((r) => ({ supported: r.supported, hw: r.supported && r.powerEfficient && r.smooth }), () => ({ supported: false, hw: false }));
      known.set(key, answer);
    }
    return answer;
  };

  // The frame rate of a playing video, from how many frames passed in how much of its own time.
  const samples = new Map();
  globalThis.codecSwitchFps = (key, frames, time) => {
    const last = samples.get(key);
    if (!last || time < last.time || frames < last.frames) { samples.set(key, { frames, time, fps: last ? last.fps : 30 }); return last ? last.fps : 30; }
    if (time - last.time < 1) return last.fps;
    const fps = (frames - last.frames) / (time - last.time) > 45 ? 60 : 30;
    samples.set(key, { frames, time, fps });
    return fps;
  };
})();
