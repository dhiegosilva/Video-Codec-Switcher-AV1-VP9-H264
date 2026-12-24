#!/usr/bin/env python3
"""Builds the store packages: dist/*-chromium-<version>.zip (Chrome Web Store, Edge Add-ons)
and dist/*-firefox-<version>.zip (addons.mozilla.org)."""
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC, DIST = ROOT / "extension", ROOT / "dist"


def pack(name, manifest):
    out = DIST / name
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(SRC.rglob("*")):
            if not f.is_file():
                continue
            rel = f.relative_to(SRC).as_posix()
            info = zipfile.ZipInfo(rel, (2020, 1, 1, 0, 0, 0))   # same files, same zip
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            data = json.dumps(manifest, indent=2).encode() + b"\n" if rel == "manifest.json" else f.read_bytes()
            z.writestr(info, data)
    print(out.relative_to(ROOT), out.stat().st_size // 1024, "KB")


def main():
    DIST.mkdir(exist_ok=True)
    chrome = json.loads((SRC / "manifest.json").read_text())
    version = chrome["version"]
    pack(f"video-codec-switcher-chromium-{version}.zip", chrome)

    firefox = json.loads(json.dumps(chrome))
    del firefox["minimum_chrome_version"]
    firefox["background"] = {"scripts": ["detect.js", "decoder.js", "background.js"]}   # Firefox has no extension service workers
    # addons.mozilla.org allows 50 characters for the name
    firefox["name"] = firefox["action"]["default_title"] = "Video Codec Switcher AV1/VP9/H264"
    firefox["browser_specific_settings"] = {
        "gecko": {
            "id": "video-codec-switcher@dhiegosilva",
            "strict_min_version": "140.0",
            "data_collection_permissions": {"required": ["none"]},
        },
        "gecko_android": {"strict_min_version": "142.0"},
    }
    pack(f"video-codec-switcher-firefox-{version}.zip", firefox)


if __name__ == "__main__":
    main()
