"""Shared Q80 encoding for local basemap generation; never resample tile pixels."""
import hashlib
import io
import os

from PIL import Image

WEBP_COMPRESSION = {'quality': 80, 'method': 6, 'keepSmallerLossless': True, 'resampled': False}
WEBP_CODEC = 'WebP Q80; original lossless encoding when smaller'


def encode_basemap_tile(tile, output):
    """Encode the original source crop, not an already-compressed trial image."""
    source_rgb = tile.convert('RGB')
    lossless, lossy = io.BytesIO(), io.BytesIO()
    source_rgb.save(lossless, format='WEBP', lossless=True, method=WEBP_COMPRESSION['method'])
    source_rgb.save(lossy, format='WEBP', lossless=False,
                    quality=WEBP_COMPRESSION['quality'], method=WEBP_COMPRESSION['method'])
    keep_lossless = lossless.tell() <= lossy.tell()
    encoded = lossless.getvalue() if keep_lossless else lossy.getvalue()
    with Image.open(io.BytesIO(encoded)) as decoded:
        if decoded.size != source_rgb.size:
            raise ValueError('WebP encoding changed tile dimensions: ' + output.name)
        decoded_rgb = decoded.convert('RGB').tobytes()
    original_rgb = source_rgb.tobytes()
    if keep_lossless and decoded_rgb != original_rgb:
        raise ValueError('Lossless fallback changed source pixels: ' + output.name)
    output.write_bytes(encoded)
    return {'file': output.name, 'bytes': len(encoded),
            'rgbSha256': hashlib.sha256(decoded_rgb).hexdigest(),
            'sourceRgbSha256': hashlib.sha256(original_rgb).hexdigest(),
            'sha256': hashlib.sha256(encoded).hexdigest(),
            'encoding': 'lossless' if keep_lossless else 'lossy-q80'}


def publish_basemap(staging, destination):
    """Publish a complete version, or confirm an identical existing generation."""
    if destination.exists():
        expected = {item.name for item in staging.iterdir()}
        if {item.name for item in destination.iterdir()} != expected:
            raise ValueError('Refusing to overwrite a different existing basemap directory')
        if any((destination / name).read_bytes() != (staging / name).read_bytes() for name in expected):
            raise ValueError('Refusing to overwrite changed basemap assets; use a new versioned output')
        return True
    os.rename(staging, destination)
    return False
