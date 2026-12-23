# Video Codec Switcher AV1/VP9/H264

A browser extension (Chrome, Edge, Brave and other Chromium browsers, Firefox 140+) that lets you choose which video codec
websites play: **VP9**, **H.264** or **AV1**. Many graphics chips cannot decode AV1 in hardware, so the processor does all the work:
more heat, fan noise and battery drain, sometimes dropped frames. The default order is VP9, H.264, AV1.

Free, no ads, no tracking, in 31 languages.

## What it does

The page asks the browser which codecs it can play (`MediaSource.isTypeSupported`, `HTMLMediaElement.canPlayType`,
`navigator.mediaCapabilities.decodingInfo`). The extension answers according to your order. Audio is never touched.

| | YouTube | Every other site |
|---|---|---|
| Visible to the page | only your first codec | your first codec and H.264 |
| Unticked codecs | hidden until a video cannot play at all | hidden |
| If a video will not start | that video moves one codec down and the page reloads once | switch the extension off for that site in the popup |

On YouTube it also skips a codec that only offers a particular video in low resolution (some have VP9 at 360p only).

It works on sites that choose their stream by asking the browser. A site that only has one codec, or that never asks, is not
changed. Tested with YouTube and a test page in Chromium (Brave) and Firefox.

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

`extension/codec-switch.js` runs in the page, `extension/bridge.js` hands it the settings, `extension/popup.*` is the toolbar
window, `extension/_locales/` holds the translations (corrections from native speakers are welcome).

Store texts and publishing steps: [store/LISTING.md](store/LISTING.md). Privacy: [PRIVACY.md](PRIVACY.md).

## Support

[GitHub Sponsors](https://github.com/sponsors/dhiegosilva).

## Licence

[Apache 2.0](LICENSE). Not affiliated with or endorsed by YouTube or Google.
