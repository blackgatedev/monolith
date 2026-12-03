# Tray icon: white four-point spark with a subtle dark outline (reads on light and dark taskbars).
# Usage: python make_tray.py out.png [size] [template]
# `template` draws the macOS menu bar version: the bare spark in black, no outline. macOS only
# uses its alpha and tints it for light and dark menu bars (python make_tray.py tray-mac.png 72 template).
import math, sys
from PIL import Image, ImageDraw, ImageFilter

out = sys.argv[1]
size = int(sys.argv[2]) if len(sys.argv) > 2 else 32
template = len(sys.argv) > 3 and sys.argv[3] == "template"
S = size * 8
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
cx = cy = S / 2
k = S / 2 * (0.96 if template else 0.86) / 128
R, T, n = (124, -4), (44, -112), 4.6
pts = []
for i in range(1400):
    t = 2 * math.pi * i / 1400
    c, s_ = math.cos(t), math.sin(t)
    x = math.copysign(abs(c) ** n, c)
    y = math.copysign(abs(s_) ** n, s_)
    pts.append((cx + (x * R[0] + y * T[0]) * k, cy + (x * R[1] + y * T[1]) * k))
if template:
    ImageDraw.Draw(img).polygon(pts, fill=(0, 0, 0, 255))
    img.resize((size, size), Image.LANCZOS).save(out)
    sys.exit(0)
# outline: dilate the shape in dark, then fill white on top
outline = Image.new("L", (S, S), 0)
ImageDraw.Draw(outline).polygon(pts, fill=255)
outline = outline.filter(ImageFilter.MaxFilter(size // 4 * 2 + 1 if size >= 24 else 5))
dark = Image.new("RGBA", (S, S), (16, 16, 16, 0))
dark.putalpha(outline.point(lambda v: int(v * 0.72)))
img.alpha_composite(dark)
ImageDraw.Draw(img).polygon(pts, fill=(255, 255, 255, 255))
img.resize((size, size), Image.LANCZOS).save(out)
