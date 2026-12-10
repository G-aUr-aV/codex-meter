"""Render Meter's SVG master with Ubuntu's SVG image loader.

Run /usr/bin/python3 scripts/make-icons.py with python3-gi,
gir1.2-rsvg-2.0, and python3-pil installed. Generated PNGs are checked in.
"""
from pathlib import Path

import gi
from PIL import Image

gi.require_version('Rsvg', '2.0')
from gi.repository import Rsvg


def render(svg, output, size):
    # Render the 512px master at native size, then resample with antialiasing.
    pixbuf = Rsvg.Handle.new_from_data(svg.encode('utf-8')).get_pixbuf()
    mode = 'RGBA' if pixbuf.get_has_alpha() else 'RGB'
    image = Image.frombytes(
        mode, (pixbuf.get_width(), pixbuf.get_height()), pixbuf.get_pixels(),
        'raw', mode, pixbuf.get_rowstride(),
    )
    image.resize((size, size), Image.Resampling.LANCZOS).save(output, optimize=True)


if __name__ == '__main__':
    public = Path(__file__).resolve().parents[1] / 'public'
    master = (public / 'register-icon.svg').read_text(encoding='utf-8')
    # Keep the meter artwork inside the maskable zone and fill the outer canvas.
    # Apple touch icons use the same opaque artwork so the OS can apply its corners.
    first_tag = master.index('>') + 1
    maskable = (
        master[:first_tag] + '<rect width="512" height="512" fill="#272d24"/>'
        '<g transform="translate(56 56) scale(.78125)">' +
        master[first_tag:].replace('</svg>', '</g></svg>')
    )
    for svg, filename, size in [
        (master, 'icon-192.png', 192), (master, 'icon-512.png', 512),
        (maskable, 'icon-maskable-512.png', 512), (maskable, 'icon-touch-180.png', 180),
    ]:
        render(svg, public / filename, size)
