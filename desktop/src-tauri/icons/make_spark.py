# Draws the Monolith four-point spark (white on black) at 1024x1024.
# Usage: python make_spark.py out.png
import sys
from PIL import Image, ImageDraw, ImageFilter

S = 4096  # supersample
img = Image.new("RGB", (S, S), (7, 7, 7))
d = ImageDraw.Draw(img)
cx, cy = S / 2, S / 2
k = S / 1024 * 3.35
import math
# Thin four-point spark: generalized astroid x=cos^n, y=sin^n, then an affine
# map onto the (slightly skewed) tip positions of the brand mark.
R = (124, -4)   # right tip
T = (44, -112)  # top tip
n = 6.0
poly = []
for i in range(2000):
    t = 2 * math.pi * i / 2000
    c, s_ = math.cos(t), math.sin(t)
    x = math.copysign(abs(c) ** n, c)
    y = math.copysign(abs(s_) ** n, s_)
    px = x * R[0] + y * T[0]
    py = x * R[1] + y * T[1]
    poly.append((cx + px * k, cy + py * k))

glow = Image.new("L", (S, S), 0)
ImageDraw.Draw(glow).polygon(poly, fill=90)
glow = glow.filter(ImageFilter.GaussianBlur(S / 60))
img.paste((255, 255, 255), (0, 0), glow)
d.polygon(poly, fill=(255, 255, 255))
img = img.resize((1024, 1024), Image.LANCZOS)
img.save(sys.argv[1])
