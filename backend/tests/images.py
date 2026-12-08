"""Small deterministic test images, built in memory."""
import io
import random

from PIL import Image, ImageDraw


def pattern(seed: int, size=(256, 192)) -> Image.Image:
    rng = random.Random(seed)
    image = Image.new("RGB", size, (255, 255, 255))
    draw = ImageDraw.Draw(image)
    for _ in range(25):
        x, y = rng.randrange(size[0]), rng.randrange(size[1])
        w, h = rng.randrange(20, 90), rng.randrange(20, 90)
        draw.rectangle([x, y, x + w, y + h], fill=tuple(rng.randrange(256) for _ in range(3)))
    return image


def encode(image: Image.Image, fmt: str, **options) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, fmt, **options)
    return buffer.getvalue()


def jpeg_with_exif(make="TestCam", model="Model 1", software="Adobe Photoshop 25.0") -> bytes:
    image = pattern(7)
    exif = image.getexif()
    exif[271], exif[272], exif[305] = make, model, software
    return encode(image, "JPEG", exif=exif)
