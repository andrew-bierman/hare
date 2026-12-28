"""Renders the Apple TV icon and top shelf images from the iOS icon: its white hare floats over its orange.

usage: python3 scripts/make-tv-icon.py   (needs Pillow; rewrites HareTV/Assets.xcassets)
"""
import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "HareTV/Assets.xcassets"
ICON = Image.open(ROOT / "Hare/Assets.xcassets/AppIcon.appiconset/icon-ios.png").convert("RGB")
ORANGE = ICON.getpixel((0, 0))
INFO = {"author": "xcode", "version": 1}

# The orange has no blue, so the blue channel is how much of the white hare covers each pixel.
coverage = ICON.getchannel("B")
HARE = Image.merge("RGBA", (*[Image.new("L", ICON.size, 255)] * 3, coverage)).crop(coverage.getbbox())


def write(folder: Path, contents: dict) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "Contents.json").write_text(json.dumps({**contents, "info": INFO}, indent=2) + "\n")


def draw(size: tuple[int, int], *, orange: bool, hare: bool) -> Image.Image:
    image = Image.new("RGBA", size, (*ORANGE, 255) if orange else (255, 255, 255, 0))
    if hare:
        # Half the height leaves room for the parallax crop around the edges.
        scale = min(size[1] * 0.5 / HARE.height, size[0] * 0.5 / HARE.width)
        mark = HARE.resize((round(HARE.width * scale), round(HARE.height * scale)), Image.LANCZOS)
        image.alpha_composite(mark, ((size[0] - mark.width) // 2, (size[1] - mark.height) // 2))
    return image.convert("RGB") if orange else image


def imageset(folder: Path, size: tuple[int, int], scales: tuple[int, ...], **layer: bool) -> None:
    images = []
    for scale in scales:
        name = f"image@{scale}x.png"
        images.append({"filename": name, "idiom": "tv", "scale": f"{scale}x"})
        folder.mkdir(parents=True, exist_ok=True)
        draw((size[0] * scale, size[1] * scale), **layer).save(folder / name, optimize=True)
    write(folder, {"images": images})


def imagestack(folder: Path, size: tuple[int, int], scales: tuple[int, ...]) -> None:
    layers = {"Front": {"orange": False, "hare": True}, "Back": {"orange": True, "hare": False}}
    write(folder, {"layers": [{"filename": f"{name}.imagestacklayer"} for name in layers]})
    for name, layer in layers.items():
        write(folder / f"{name}.imagestacklayer", {})
        imageset(folder / f"{name}.imagestacklayer/Content.imageset", size, scales, **layer)


def main() -> None:
    write(CATALOG, {})
    brand = CATALOG / "AppIcon.brandassets"
    imagestack(brand / "App Icon - App Store.imagestack", (1280, 768), (1,))
    imagestack(brand / "App Icon.imagestack", (400, 240), (1, 2))
    imageset(brand / "Top Shelf Image Wide.imageset", (2320, 720), (1, 2), orange=True, hare=True)
    imageset(brand / "Top Shelf Image.imageset", (1920, 720), (1, 2), orange=True, hare=True)
    roles = [
        ("App Icon - App Store.imagestack", "primary-app-icon", "1280x768"),
        ("App Icon.imagestack", "primary-app-icon", "400x240"),
        ("Top Shelf Image Wide.imageset", "top-shelf-image-wide", "2320x720"),
        ("Top Shelf Image.imageset", "top-shelf-image", "1920x720"),
    ]
    assets = [{"filename": f, "idiom": "tv", "role": role, "size": size} for f, role, size in roles]
    write(brand, {"assets": assets})


main()
