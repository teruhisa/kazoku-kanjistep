#!/usr/bin/env python3
"""
Repeatable costume sprite processor for kazoku-kanjistep mascots.

Converts solid-white-background Nano Banana JPG/PNG costume illustrations into
clean, halo-free 256x256 transparent RGBA PNG sprites (and 96x96 mini head badges)
matching `public/assets/mascots/{moko,komugi}-*.png`.

Uses edge-connected flood fill so interior white fur, kimono collars, and snow trims
stay 100% opaque while outer white backgrounds become crisply transparent.
"""

import collections
import os
import sys
from PIL import Image


def is_bg_candidate(r: int, g: int, b: int) -> bool:
    hi = max(r, g, b)
    lo = min(r, g, b)
    # Near-white low-saturation background pixels outside dark brown outlines
    return lo >= 232 and (hi - lo) <= 20


def remove_white_bg_floodfill(img: Image.Image) -> Image.Image:
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()

    visited = bytearray(w * h)
    bg_mask = bytearray(w * h)
    q = collections.deque()

    def try_seed(x: int, y: int) -> None:
        idx = y * w + x
        if visited[idx]:
            return
        r, g, b, a = px[x, y]
        if a == 0 or is_bg_candidate(r, g, b):
            visited[idx] = 1
            bg_mask[idx] = 1
            q.append((x, y))

    for x in range(w):
        try_seed(x, 0)
        try_seed(x, h - 1)
    for y in range(h):
        try_seed(0, y)
        try_seed(w - 1, y)

    while q:
        x, y = q.popleft()
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                nidx = ny * w + nx
                if not visited[nidx]:
                    r, g, b, a = px[nx, ny]
                    if a == 0 or is_bg_candidate(r, g, b):
                        visited[nidx] = 1
                        bg_mask[nidx] = 1
                        q.append((nx, ny))

    # Clear background pixels
    for y in range(h):
        row = y * w
        for x in range(w):
            if bg_mask[row + x]:
                px[x, y] = (0, 0, 0, 0)

    # 1px anti-alias de-fringe on foreground border pixels adjacent to bg_mask
    border_updates = []
    for y in range(h):
        row = y * w
        for x in range(w):
            if bg_mask[row + x]:
                continue
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            # Check if adjacent to background
            touches_bg = False
            for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if 0 <= nx < w and 0 <= ny < h and bg_mask[ny * w + nx]:
                    touches_bg = True
                    break
            if not touches_bg:
                continue
            lum = (r + g + b) / 3.0
            sat = max(r, g, b) - min(r, g, b)
            if lum >= 205 and sat <= 28:
                new_a = max(0, min(255, int(round((245.0 - lum) / 40.0 * 255.0))))
                border_updates.append((x, y, (r, g, b, min(a, new_a))))

    for x, y, val in border_updates:
        px[x, y] = val

    return rgba


def fit_centered_square(rgba: Image.Image, size: int = 256, pad_ratio: float = 0.05) -> Image.Image:
    bbox = rgba.getbbox()
    if not bbox:
        return Image.new("RGBA", (size, size), (0, 0, 0, 0))
    cropped = rgba.crop(bbox)
    cw, ch = cropped.size
    inner = max(1, int(round(size * (1.0 - 2.0 * pad_ratio))))
    scale = min(inner / cw, inner / ch)
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ox = (size - nw) // 2
    oy = (size - nh) // 2
    canvas.paste(resized, (ox, oy), resized)
    return canvas


def build_mini_badge(study_rgba: Image.Image, size: int = 96) -> Image.Image:
    bbox = study_rgba.getbbox()
    if not bbox:
        return Image.new("RGBA", (size, size), (0, 0, 0, 0))
    x0, y0, x1, y1 = bbox
    h = y1 - y0
    # Frame upper ~72% (head + festive collar/ribbon)
    head_crop = study_rgba.crop((x0, y0, x1, y0 + int(h * 0.72)))
    return fit_centered_square(head_crop, size=size, pad_ratio=0.04)


def process_pair(src_path: str, dst_path: str, size: int = 256, also_mini_path: str | None = None) -> None:
    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    with Image.open(src_path) as im:
        clean = remove_white_bg_floodfill(im)
        final_img = fit_centered_square(clean, size=size, pad_ratio=0.05)
        final_img.save(dst_path, "PNG", optimize=True)
        if also_mini_path:
            mini = build_mini_badge(clean, size=96)
            mini.save(also_mini_path, "PNG", optimize=True)


def main() -> int:
    if len(sys.argv) < 3:
        print("Usage: process-costume-assets.py <src> <dst> [--mini <mini_dst>]", file=sys.stderr)
        return 2
    src = sys.argv[1]
    dst = sys.argv[2]
    mini_dst = None
    if len(sys.argv) >= 5 and sys.argv[3] == "--mini":
        mini_dst = sys.argv[4]
    process_pair(src, dst, size=256, also_mini_path=mini_dst)
    print(f"OK {dst}" + (f" (+ {mini_dst})" if mini_dst else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
