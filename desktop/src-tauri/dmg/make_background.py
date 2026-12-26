# Background of the macOS installer window (the .dmg): near-black like the app, the lockup on top,
# a soft pool of light under each icon so the black app icon stands out, and an arrow between them.
# Finder draws the icons and their labels itself, the labels in black in light mode and white in dark
# mode whatever the picture, so each label gets a mid-grey plate that both can be read on; positions must match `bundle.macOS.dmg` in
# tauri.macos.conf.json (window 660 x 420, app at 180,200, Applications at 480,200).
#
# Usage (needs Pillow):  python make_background.py
# Writes background.png (660 x 420) and background@2x.png. Finder only shows a sharp picture on
# Retina displays from a TIFF that holds both, which the release build makes with Apple's own tool:
#   tiffutil -cathidpicheck background.png background@2x.png -out background.tiff
import os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "..", "..", ".."))
W, H = 660, 420
APP, APPS = (180, 200), (480, 200)
# Where Finder centres an icon's label, below the icon's centre (128 px icons, 16 px text; measured
# on macOS 26), and the plate drawn behind it.
LABEL_DY, PLATE_W, PLATE_H, PLATE_GREY = 84, 132, 26, 122


def font(px):
    for path in [
        os.path.join(REPO, "node_modules", "@fontsource-variable", "inter", "files", "inter-latin-wght-normal.woff2"),
        "C:/Windows/Fonts/segoeui.ttf", "/System/Library/Fonts/SFNS.ttf", "/System/Library/Fonts/Helvetica.ttc",
    ]:
        try:
            return ImageFont.truetype(path, px)
        except Exception:
            continue
    return ImageFont.load_default()


def render(scale):
    w, h = W * scale, H * scale
    # vertical gradient, #161616 -> #0a0a0a
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        v = round(22 - 12 * (y / (h - 1)))
        for x in range(w):
            px[x, y] = (v, v, v)
    img = img.convert("RGBA")

    # pools of light under the two icons
    glow = Image.new("L", (w, h), 0)
    g = ImageDraw.Draw(glow)
    for cx, cy in (APP, APPS):
        r = 118 * scale
        g.ellipse((cx * scale - r, cy * scale - r + 6 * scale, cx * scale + r, cy * scale + r + 6 * scale), fill=46)
    glow = glow.filter(ImageFilter.GaussianBlur(46 * scale))
    img = Image.composite(Image.new("RGBA", (w, h), (255, 255, 255, 255)), img, glow)

    d = ImageDraw.Draw(img, "RGBA")

    # lockup, top centre
    lock = Image.open(os.path.join(REPO, "desktop", "public", "brand", "lockup.png")).convert("RGBA")
    lh = 34 * scale
    lw = round(lock.width * lh / lock.height)
    lock = lock.resize((lw, lh), Image.LANCZOS)
    lock.putalpha(lock.getchannel("A").point(lambda a: int(a * 0.92)))
    img.alpha_composite(lock, ((w - lw) // 2 - 4 * scale, 30 * scale))

    # arrow from the app to Applications
    y = APP[1] * scale
    x0, x1 = (APP[0] + 86) * scale, (APPS[0] - 86) * scale
    arrow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    a = ImageDraw.Draw(arrow)
    col = (255, 255, 255, 120)
    a.line((x0, y, x1, y), fill=col, width=2 * scale)
    head = 9 * scale
    a.line((x1 - head, y - head, x1, y), fill=col, width=2 * scale)
    a.line((x1 - head, y + head, x1, y), fill=col, width=2 * scale)
    img.alpha_composite(arrow)

    # plates behind the two labels
    for cx, cy in (APP, APPS):
        x0, y0 = (cx - PLATE_W / 2) * scale, (cy + LABEL_DY - PLATE_H / 2) * scale
        d.rounded_rectangle((x0, y0, x0 + PLATE_W * scale, y0 + PLATE_H * scale), radius=PLATE_H * scale / 2,
                            fill=(PLATE_GREY, PLATE_GREY, PLATE_GREY, 255), outline=(255, 255, 255, 18), width=scale)

    # caption
    f = font(13 * scale)
    text = "Drag Monolith into Applications"
    box = d.textbbox((0, 0), text, font=f)
    d.text(((w - (box[2] - box[0])) // 2, 352 * scale), text, font=f, fill=(255, 255, 255, 150))
    return img.convert("RGB")


one, two = render(1), render(2)
one.save(os.path.join(HERE, "background.png"), dpi=(72, 72))
two.save(os.path.join(HERE, "background@2x.png"), dpi=(144, 144))
print("wrote background.png and background@2x.png")
