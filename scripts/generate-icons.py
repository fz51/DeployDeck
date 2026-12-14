#!/usr/bin/env python3
"""生成 DeployDeck 跨平台桌面端图标（PNG / ICO / macOS ICNS），零第三方依赖。"""

import math
import os
import struct
import subprocess
import tempfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ICONS_DIR = ROOT / "apps" / "desktop" / "src-tauri" / "icons"


def make_rgba_icon(size: int) -> bytes:
    """绘制深蓝紫渐变圆角底座 + 白色极简发射台/甲板符号。"""
    buf = bytearray(size * size * 4)
    radius = size * 0.22
    cx = size / 2.0
    cy = size / 2.0

    for y in range(size):
        for x in range(size):
            # 圆角矩形 SDF
            dx = abs(x + 0.5 - cx) - (size / 2.0 - radius)
            dy = abs(y + 0.5 - cy) - (size / 2.0 - radius)
            dist = math.hypot(max(dx, 0.0), max(dy, 0.0)) + min(max(dx, dy), 0.0) - radius
            alpha = max(0.0, min(1.0, 0.5 - dist))
            if alpha <= 0.0:
                continue

            # 背景渐变 (#1e1b4b -> #2563eb -> #0ea5e9)
            t = (x + y) / (2.0 * size)
            r = int(20 + 22 * t)
            g = int(28 + 100 * t)
            b = int(78 + 155 * t)

            # 归一化坐标 [-1, 1]
            nx = (x + 0.5 - cx) / (size * 0.36)
            ny = (y + 0.5 - cy) / (size * 0.36)

            # 顶部向上发射箭头（发布）
            in_arrow = (
                (-0.85 <= ny <= 0.15)
                and (abs(nx) <= (ny + 0.85) * 0.72)
                and not (ny > -0.15 and abs(nx) > 0.24)
            )
            # 箭头竖杆
            in_stem = (-0.2 <= ny <= 0.32) and (abs(nx) <= 0.22)
            # 底部双层“台/甲板”（控制台 + 稳定底座）
            in_deck1 = (0.48 <= ny <= 0.68) and (abs(nx) <= 0.88)
            in_deck2 = (0.78 <= ny <= 0.94) and (abs(nx) <= 0.64)

            if in_arrow or in_stem:
                r, g, b = 255, 255, 255
            elif in_deck1:
                r, g, b = 125, 211, 252
            elif in_deck2:
                r, g, b = 56, 189, 248

            idx = (y * size + x) * 4
            buf[idx] = r
            buf[idx + 1] = g
            buf[idx + 2] = b
            buf[idx + 3] = int(alpha * 255)

    return bytes(buf)


def encode_png(size: int, rgba: bytes) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)
        raw.extend(rgba[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


def write_ico(path: Path, png_map: dict[int, bytes]) -> None:
    sizes = sorted(png_map.keys())
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = bytearray()
    blobs = bytearray()
    for sz in sizes:
        data = png_map[sz]
        dim = 0 if sz >= 256 else sz
        entries.extend(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
        blobs.extend(data)
    path.write_bytes(header + bytes(entries) + bytes(blobs))


def main() -> None:
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    pngs: dict[int, bytes] = {}
    for sz in (16, 32, 64, 128, 256, 512):
        pngs[sz] = encode_png(sz, make_rgba_icon(sz))

    (ICONS_DIR / "32x32.png").write_bytes(pngs[32])
    (ICONS_DIR / "128x128.png").write_bytes(pngs[128])
    (ICONS_DIR / "128x128@2x.png").write_bytes(pngs[256])
    (ICONS_DIR / "icon.png").write_bytes(pngs[512])
    write_ico(ICONS_DIR / "icon.ico", {16: pngs[16], 32: pngs[32], 64: pngs[64], 128: pngs[128], 256: pngs[256]})

    # macOS iconutil 生成 .icns
    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / "DeployDeck.iconset"
        iconset.mkdir()
        mapping = {
            "icon_16x16.png": 16,
            "icon_16x16@2x.png": 32,
            "icon_32x32.png": 32,
            "icon_32x32@2x.png": 64,
            "icon_128x128.png": 128,
            "icon_128x128@2x.png": 256,
            "icon_256x256.png": 256,
            "icon_256x256@2x.png": 512,
            "icon_512x512.png": 512,
        }
        for name, sz in mapping.items():
            (iconset / name).write_bytes(pngs[sz])
        rc = subprocess.run(
            ["iconutil", "-c", "icns", str(iconset), "-o", str(ICONS_DIR / "icon.icns")],
            capture_output=True,
            text=True,
        )
        if rc.returncode != 0:
            raise RuntimeError(f"iconutil failed: {rc.stderr}")

    print(f"Generated icons in {ICONS_DIR}")


if __name__ == "__main__":
    main()
