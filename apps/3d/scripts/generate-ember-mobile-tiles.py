"""Convert the extracted Ember rasters to aligned Q80 256px Leaflet tiles.

Optional local import only: Python + Pillow, no source dump required to build the app.
No AI processing, reprojection, sharpening, brightness edits or source upscaling.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
from pathlib import Path
import tempfile

from PIL import Image, features
from lib.basemap_webp import WEBP_CODEC, WEBP_COMPRESSION, encode_basemap_tile, publish_basemap

ROOT = Path(__file__).resolve().parent.parent
LEVELS = [(3, 2048), (4, 4096)]
# Existing CRS.Simple view bounds; x=lng*2**z, y=-lat*2**z.
WEST, EAST, NORTH, SOUTH = -80, 300, 0, -230

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', nargs='?', type=Path, default=ROOT / 'source/手游提取资源/烬区/战术底图/完整底图')
    parser.add_argument('--output', type=Path, default=ROOT / 'public/maps/ember-mobile-q80-v1')
    args = parser.parse_args()
    if not features.check('webp'):
        raise RuntimeError('Pillow must support WebP')

    images, sources = {}, []
    for zoom, size in LEVELS:
        filename = args.source / f'烬区_{size}x{size}_原始像素.png'
        with Image.open(filename) as original:
            if original.size != (size, size):
                raise ValueError(f'Unexpected source dimensions: {filename}')
            images[zoom] = original.convert('RGB')
        sources.append({'zoom': zoom, 'size': size, 'sha256': hashlib.sha256(filename.read_bytes()).hexdigest()})

    jobs, levels = [], []
    for zoom, size in LEVELS:
        scale = 2 ** zoom
        x0, x1 = math.floor(WEST * scale / 256), math.ceil(EAST * scale / 256) - 1
        y0, y1 = math.floor(-NORTH * scale / 256), math.ceil(-SOUTH * scale / 256) - 1
        levels.append({'zoom': zoom, 'minX': x0, 'maxX': x1, 'minY': y0, 'maxY': y1})
        jobs.extend((zoom, x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1))

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent, prefix='.ember-mobile-tiles-') as temporary:
        staging = Path(temporary) / 'tiles'
        staging.mkdir()

        def generate(job):
            zoom, x, y = job
            # Keep original source pixels and black padding in the existing pan margins.
            tile = images[zoom].crop((x * 256, y * 256, (x + 1) * 256, (y + 1) * 256))
            return encode_basemap_tile(tile, staging / f'{zoom}_{x}_{y}.webp')

        with ThreadPoolExecutor(max_workers=4) as pool:
            tiles = list(pool.map(generate, jobs))
        manifest = {
            'source': 'User-provided mobile MapCracked tactical rasters',
            'crs': 'Leaflet CRS.Simple (game-local, not geographic coordinates)',
            'registration': 'At z4, source pixel (x,y) = global tile pixel (x,y); lng=x/16, lat=-y/16',
            'tileSize': 256, 'codec': WEBP_CODEC, 'compression': WEBP_COMPRESSION,
            'sources': sources, 'levels': levels, 'tiles': tiles,
        }
        (staging / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', 'utf-8')
        unchanged = publish_basemap(staging, args.output)
    print(json.dumps({'output': str(args.output), 'tiles': len(tiles),
                      'bytes': sum(tile['bytes'] for tile in tiles), 'levels': levels,
                      'unchanged': unchanged}), flush=True)


if __name__ == '__main__':
    main()
