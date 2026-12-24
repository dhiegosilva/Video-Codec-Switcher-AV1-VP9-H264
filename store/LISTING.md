# Store listings: paste-ready

Packages: `python3 tools/build.py` writes `dist/video-codec-switcher-chromium-2.2.0.zip` (Chrome, Edge) and
`dist/video-codec-switcher-firefox-2.2.0.zip` (Firefox). Name and short description come from the package in 31 languages.
The long description below is English only.

| Store | Name shown |
|---|---|
| Chrome, Edge | Video Codec Switcher AV1/VP9/H264 (YouTube and more...) |
| Firefox (50 characters at most) | Video Codec Switcher AV1/VP9/H264 |

If a store rejects "YouTube" in the name (trademark rules), use the Firefox name there.

## Description (all stores)

```
Does video stutter, make your laptop fan spin up or drain the battery? Many graphics chips cannot decode AV1 in hardware, so the processor does all the work when a site streams it. Video Codec Switcher lets you choose which video codec you get: VP9, H.264 or AV1.

CHOOSE YOUR OWN ORDER
Click the toolbar icon, move codecs up or down, or untick the ones you never want. An unticked codec is blocked.

WORKS ON YOUTUBE AND OTHER VIDEO SITES
On YouTube the page is offered your first choice, and a video that cannot play with it steps to the next codec by itself. A codec that only has a video in low resolution is skipped.
On other sites that pick their stream by asking the browser, codecs ranked below your first choice are hidden, and H.264 stays available as a fallback while it is ticked.

SEE WHAT IS PLAYING
The toolbar icon shows the codec of the playing video, coloured by whether your graphics chip can decode it. The popup lists the videos on the tab with their codec, resolution and dropped frames, says why when a codec cannot be told, and offers a better codec when a video drops frames.

SETTINGS PER WEBSITE
Give a site its own codec order, or switch the extension off there. Optionally sync your settings through your browser account.

RECOMMENDED FOR YOUR DEVICE
The popup uses the browser's own decoder test to mark the codec your hardware handles best, and explains why.

PRIVATE AND OPEN
No data collected, no analytics, no ads. To name a video's codec it may re-read parts of the file the page is already playing. Open source under the MIT licence:
https://github.com/dhiegosilva/Video-Codec-Switcher-AV1-VP9-H264

Audio is never changed. Not affiliated with or endorsed by YouTube or Google.
```

## Justifications (Chrome and Edge ask for these)

- **Single purpose:** Let the user choose which video codec (VP9, H.264, AV1) websites stream.
- **`storage`:** Saves the codec order and the per-site settings, on the device; copied to the browser account only if the user turns on sync.
- **Access to all sites (`*://*/*`):** Video is streamed by many websites and embedded players. A content script must run before
  the page's own code to answer its codec-support checks according to the user's order and to refuse unticked codecs. To name a video's codec, the extension reads parts of the video file or playlist the page is playing; players often load it from another server than the page, which only the extension (not a page script) may read. This happens for playing videos (toolbar badge, can be turned off), unticked codecs and the open popup. Nothing is sent to the developer.
- **Remote code:** none.
- **Data usage:** no user data collected; tick the three certifications.
- **Privacy policy URL:** https://github.com/dhiegosilva/Video-Codec-Switcher-AV1-VP9-H264/blob/main/PRIVACY.md

## Test notes for reviewers

```
No account needed. Open https://www.youtube.com/watch?v=aqz-KE-bpKQ, right-click the video > "Stats for nerds": Codecs shows vp09.
Open the toolbar popup, put H.264 first, reload: Codecs shows avc1.
```

## Pictures (`store/assets/`)

- Screenshots 1280x800: `screenshot-1` to `screenshot-4` (all stores).
- Chrome small tile: `promo-small-440x280.jpg`. Edge logo: `edge-logo-300x300.png`.

## Publishing

**Edge Add-ons** (free): https://partner.microsoft.com/dashboard/microsoftedge > register once > Create new extension > upload the
chromium zip > category *Productivity* > paste the texts > Publish. Search terms: video codec, AV1, VP9, H264, YouTube, codec
switcher, h264ify. The first submission has to be done on the website.

**Firefox** (free): https://addons.mozilla.org/developers/ > Submit a new add-on > *On this site* > upload the firefox zip >
"Do you use a minifier or bundler?" **No** > category *Photos, Music & Videos*, licence *MIT*. Or from the command line with
API keys from https://addons.mozilla.org/developers/addon/api/key/ (keep them out of the repository):

```sh
python3 -m zipfile -e dist/video-codec-switcher-firefox-2.2.0.zip /tmp/vcs-firefox
WEB_EXT_API_KEY=... WEB_EXT_API_SECRET=... npx web-ext sign --channel listed --source-dir /tmp/vcs-firefox --amo-metadata store/amo.json
```

**Chrome Web Store:** Package > Upload new package on the existing item (or New item). Because 2.1.0 asks for access to all
sites, people who already installed an earlier version must accept the new permission before it runs again.
