# Video Codec Switcher AV1/VP9/H264

A browser extension (Chrome, Edge, Brave and other Chromium browsers, Firefox 140+) that lets you choose which video codec
websites play: **VP9**, **H.264** or **AV1**. Many graphics chips cannot decode AV1 in hardware, so the processor does all the work:
more heat, fan noise and battery drain, sometimes dropped frames. The default order is VP9, H.264, AV1.

Free, no ads, no tracking, in 33 locales.

## What it does

The page asks the browser which codecs it can play (`MediaSource.isTypeSupported`, `HTMLMediaElement.canPlayType`,
`navigator.mediaCapabilities.decodingInfo`). The extension answers according to your order. Audio is never touched.

Unticked codecs are also blocked at playback: `MediaSource` refuses a stream in them, and a video file or HLS playlist in them
is paused (its codec is read from the file's header or index, also when the file is on another server).

| | YouTube | Every other site |
|---|---|---|
| Visible to the page | only your first codec | your first codec, and H.264 while ticked |
| Unticked codecs | blocked | blocked |
| If a video will not start | that video moves one codec down and the page reloads once | switch the extension off for that site in the popup |

On YouTube it also skips a codec that only offers a particular video in low resolution (some have VP9 at 360p only).

The order only matters on sites that offer more than one codec; a site with H.264 only plays H.264 unless you untick it.
The toolbar icon shows the playing video's codec (green: the graphics chip can decode it, orange: the processor does), and the popup lists the tab's videos with their codec, and each site can have its own settings. Settings can optionally be synced
through the browser account (Brave does not sync extension settings).

DRM streaming services (Netflix, Prime Video, Disney+ and others) are asked through the same browser checks, plus
`requestMediaKeySystemAccess`. This is tested with the browser's ClearKey module only, not against the services themselves.

Not covered: players that run entirely inside a web worker, and video files whose server refuses a second request for them.

The popup checks your hardware with the browser's own decoder test and marks a "recommended" codec.

## Install from source

- Chrome, Edge, Brave: `chrome://extensions` > Developer mode > **Load unpacked** > the `extension/` folder.
- Firefox: run `python3 tools/build.py`, then `about:debugging` > This Firefox > **Load Temporary Add-on** >
  `dist/video-codec-switcher-firefox-*.zip`.

## Develop

```sh
python3 tools/build.py        # dist/: one zip for Chrome and Edge, one for Firefox
node test/test.mjs            # headless Chromium/Brave, includes a live YouTube check (NO_YOUTUBE=1 skips it)
node test/firefox.mjs         # headless Firefox, after build.py
node store/render.mjs         # icons and store pictures from store/src
```

`extension/codec-switch.js` runs in the page, `extension/bridge.js` hands it the settings and handles video files (their codec
is read by `extension/detect.js`, through `extension/background.js` for files on a server, which also draws the toolbar
badge), `extension/decoder.js` asks what the graphics chip can do, `extension/popup.*` is the toolbar window, `extension/_locales/` holds the translations (corrections from native speakers are welcome).

Store texts and publishing steps: [store/LISTING.md](store/LISTING.md). Privacy: [PRIVACY.md](PRIVACY.md).

## Support

[GitHub Sponsors](https://github.com/sponsors/dhiegosilva).

## Licence

[MIT](LICENSE). Not affiliated with or endorsed by YouTube or Google.
