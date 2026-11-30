"""Slice both recovered native PC Trench ClipMap levels into Q80 Leaflet tiles.

Local asset generation requires Pillow. App builds and users only need the
generated public/maps files, not Python, the game installation or source/.
No resampling, enhancement, reprojection or use of the JPEG preview.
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
WEST, EAST, NORTH, SOUTH = -80, 300, 0, -230
LEVELS = ((3, 2048, 1, 16), (4, 4096, 0, 64))


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, default=ROOT / 'source/PC提取资源/堑壕战/底图')
    parser.add_argument('--output', type=Path, default=ROOT / 'public/maps/trench-pc-q80-v1')
    args = parser.parse_args()
    if not features.check('webp'):
        raise RuntimeError('Pillow must support WebP')

    record_path = args.source / '原生Mip恢复记录.json'
    records = json.loads(record_path.read_text('utf-8'))
    if records['sourcePlatform'] != 'pc' or records['sourceAsset'] != '/Game/BluePrints/Map/Textures/Retrowar/ClipMap_Retrowar':
        raise ValueError('Not the recovered PC Trench ClipMap')
    images, sources = {}, []
    for zoom, size, mip, tile_count in LEVELS:
        record = next(item for item in records['levels'] if item['mip'] == mip)
        filename = args.source / f'堑壕战_PC原始底图_{size}.png'
        if record['size'] != size or record['nativeTileCount'] != tile_count or record['nativeTileSize'] != 512:
            raise ValueError('Native source level dimensions disagree')
        if record['file'] != filename.name or sha256(filename.read_bytes()) != record['sha256']:
            raise ValueError('Recovered native source checksum mismatch')
        with Image.open(filename) as original:
            if original.size != (size, size):
                raise ValueError('Unexpected source raster dimensions')
            images[zoom] = original.convert('RGB')
        if sha256(images[zoom].tobytes()) != record['rgbSha256']:
            raise ValueError('Recovered source pixel checksum mismatch')
        sources.append({'zoom': zoom, 'size': size, 'nativeMip': mip,
                        'nativeTileSize': 512, 'nativeTileCount': tile_count,
                        'sha256': record['sha256'], 'rgbSha256': record['rgbSha256']})

    jobs, levels = [], []
    for zoom, size, mip, _ in LEVELS:
        scale = 2 ** zoom
        x0, x1 = math.floor(WEST * scale / 256), math.ceil(EAST * scale / 256) - 1
        y0, y1 = math.floor(-NORTH * scale / 256), math.ceil(-SOUTH * scale / 256) - 1
        levels.append({'zoom': zoom, 'sourceSize': size, 'nativeMip': mip,
                       'minX': x0, 'maxX': x1, 'minY': y0, 'maxY': y1})
        jobs.extend((zoom, x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1))

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent, prefix='.trench-pc-tiles-') as temporary:
        staging = Path(temporary) / 'tiles'
        staging.mkdir()

        def generate(job):
            zoom, x, y = job
            # CRS.Simple x=lng*2**z, y=-lat*2**z; preserve the existing pan margins.
            # Pillow supplies black outside the actual raster, not copied edge pixels.
            tile = images[zoom].crop((x * 256, y * 256, (x + 1) * 256, (y + 1) * 256))
            filename = f'{zoom}_{x}_{y}.webp'
            output = staging / filename
            return encode_basemap_tile(tile, output)

        with ThreadPoolExecutor(max_workers=4) as pool:
            tiles = list(pool.map(generate, jobs))
        manifest = {
            'format': 'deltaforce-local-basemap', 'version': 1, 'mapId': 'trench',
            'sourcePlatform': 'pc', 'sourceAsset': records['sourceAsset'],
            'sourceRecoverySha256': sha256(record_path.read_bytes()),
            'crs': 'Leaflet CRS.Simple (game-local, not geographic coordinates)',
            'mapBounds': {'west': WEST, 'east': EAST, 'north': NORTH, 'south': SOUTH},
            'registration': 'z4: source pixel (x,y) -> lng=x/16, lat=-y/16; z3 uses the independent native Mip1',
            'resampling': 'none; each native level is directly cropped into 256px tiles',
            'tileSize': 256, 'codec': WEBP_CODEC, 'compression': WEBP_COMPRESSION,
            'minNativeZoom': 3, 'maxNativeZoom': 4,
            'sources': sources, 'levels': levels, 'tiles': tiles,
        }
        (staging / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', 'utf-8')
        unchanged = publish_basemap(staging, args.output)
    print(json.dumps({'output': str(args.output), 'tiles': len(tiles),
                      'bytes': sum(tile['bytes'] for tile in tiles),
                      'nativeLevels': [item['size'] for item in sources],
                      'unchanged': unchanged}), flush=True)


if __name__ == '__main__':
    main()
