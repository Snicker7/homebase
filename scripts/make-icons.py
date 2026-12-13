"""Draw Homebase's app icons: a house in coin on paper.

Run from the repository root: python3 scripts/make-icons.py
Colours are the dark theme's --paper and --coin from css/style.css.
"""
from PIL import Image, ImageDraw

PAPER = (27, 25, 23)
COIN = (217, 160, 102)
SCALE = 4  # draw large, shrink once, for smooth edges


def house(size, inset):
    """inset is the share of the canvas kept clear on each side."""
    big = size * SCALE
    img = Image.new('RGB', (big, big), PAPER)
    d = ImageDraw.Draw(img)
    lo, hi = big * inset, big * (1 - inset)
    w = hi - lo
    mid = big / 2
    eave = lo + w * 0.44
    # Roof, then walls, then a door cut back out in paper.
    d.polygon([(mid, lo + w * 0.04), (hi, eave), (lo, eave)], fill=COIN)
    d.rectangle([lo + w * 0.14, eave - 1, hi - w * 0.14, hi - w * 0.02], fill=COIN)
    d.rectangle([mid - w * 0.11, hi - w * 0.34, mid + w * 0.11, hi - w * 0.02], fill=PAPER)
    return img.resize((size, size), Image.LANCZOS)


# A maskable icon is cropped to a circle or squircle by the launcher, so its
# mark stays inside the middle 60%.
house(192, 0.20).save('icons/icon-192.png')
house(512, 0.20).save('icons/icon-512.png')
house(512, 0.28).save('icons/icon-maskable-512.png')
house(180, 0.20).save('icons/apple-touch-icon.png')
