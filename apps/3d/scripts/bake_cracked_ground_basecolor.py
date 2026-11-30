"""Make a seam-safe static ground inspection bake from recovered source layers.

The original shader's distance-dependent flipping/translation, wetness, normals,
and height blending are NOT reproduced. The 3-bit blend factor is interpreted
as UNORM3; the source tiling scalar is used as repeats/metre for this inspection
bake. These shader conventions are not independently game-render verified.
"""
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

from recover_cracked_ground_materials import OUT as WORK


BASE = Path(__file__).resolve().parents[1]
OUT = BASE / 'resources/exports-cracked-source-materials/ground'
RESOLUTION = 1024
GUTTER = 2
TILE_METRES = 252


def linear(rgb):
    rgb = rgb.astype(np.float32) / 255
    return np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)


def srgb(rgb):
    return np.clip(np.rint(np.where(rgb <= .0031308, rgb * 12.92,
                                   1.055 * np.maximum(rgb, 0) ** (1 / 2.4) - .055) * 255), 0, 255).astype(np.uint8)


def weighted_neighbours(packed, x, y, layer):
    # World XY is in metres; clipmap patches have 128 texels per 128 metres.
    # Sample at the source pixel-centre convention, not a rescaled bounding box.
    px, py = np.clip(x - .5, 0, 2017), np.clip(y - .5, 0, 2017)
    ix, iy = np.floor(px).astype(np.int32), np.floor(py).astype(np.int32)
    tx, ty = px - ix, py - iy
    result = np.zeros(np.broadcast_shapes(x.shape, y.shape), np.float32)
    for ox, wx in ((0, 1 - tx), (1, tx)):
        for oy, wy in ((0, 1 - ty), (1, ty)):
            value = packed[np.minimum(iy + oy, 2017), np.minimum(ix + ox, 2017)]
            overlay, primary = value[..., 0] >> 3, value[..., 1] >> 3
            factor = (value[..., 0] & 7).astype(np.float32) / 7
            weight = (overlay == layer) * factor + (primary == layer) * (1 - factor)
            result += weight * wx * wy
    return result


def sample_repeat(image, x, y):
    h, w = image.shape[:2]
    px, py = np.mod(x, 1) * w - .5, np.mod(y, 1) * h - .5
    ix, iy = np.floor(px).astype(np.int32), np.floor(py).astype(np.int32)
    tx, ty = px - ix, py - iy
    result = np.zeros((len(x), 3), np.float32)
    for ox, wx in ((0, 1 - tx), (1, tx)):
        for oy, wy in ((0, 1 - ty), (1, ty)):
            result += image[(iy + oy) % h, (ix + ox) % w] * (wx * wy)[:, None]
    return result


def evaluate(packed, textures, parameters, x, y):
    shape = np.broadcast_shapes(x.shape, y.shape)
    xx, yy = np.broadcast_arrays(x, y)
    result = np.zeros((*shape, 3), np.float32)
    total = np.zeros(shape, np.float32)
    for layer, image in enumerate(textures):
        weight = weighted_neighbours(packed, x, y, layer)
        mask = weight > 1e-8
        if not mask.any():
            continue
        scale = parameters[layer]['TillingParameter']
        colour = sample_repeat(image, xx[mask] * scale, (yy[mask] - 2016) * scale)
        result[mask] += colour * weight[mask, None]
        total += weight
    assert np.allclose(total, 1, atol=1e-6)
    return srgb(result)


def main():
    OUT.mkdir(exist_ok=True)
    report = json.loads((WORK / 'ground-source-inspection.json').read_text())
    packed = np.load(WORK / 'source-packed-weightmap-mip-0.npz')['packed'][:2018, :2018]
    textures = [linear(np.array(Image.open(WORK / b['relative_png']).convert('RGB')))
                for b in report['layer_bindings']]
    parameters = report['layers']
    length = RESOLUTION + 2 * GUTTER
    steps = (np.arange(length, dtype=np.float32) - GUTTER + .5) * TILE_METRES / RESOLUTION
    tiles = []
    for y0 in range(0, 2016, TILE_METRES):
        for x0 in range(0, 2016, TILE_METRES):
            rgb = np.empty((length, length, 3), np.uint8)
            for row in range(0, length, 64):
                x = x0 + steps[None, :]
                y = y0 + steps[row:row + 64, None]
                rgb[row:row + 64] = evaluate(packed, textures, parameters, x, y)
            path = OUT / f'ground-x{x0:04}-y{y0:04}.png'
            Image.fromarray(rgb).save(path)
            tiles.append(dict(x=x0, y=y0, metres=TILE_METRES, pixels=length,
                              inner_pixels=RESOLUTION, gutter=GUTTER, png=path.name,
                              png_sha256=hashlib.sha256(path.read_bytes()).hexdigest()))
            print('BAKED', len(tiles), '/ 64', path.name, flush=True)
    seams = []
    by_xy = {(t['x'], t['y']): t for t in tiles}
    for (x, y), tile in by_xy.items():
        a = np.array(Image.open(OUT / tile['png']))
        for dx, dy in ((252, 0), (0, 252)):
            other = by_xy.get((x + dx, y + dy))
            if other is None:
                continue
            b = np.array(Image.open(OUT / other['png']))
            first = a[:, -4:] if dx else a[-4:, :]
            second = b[:, :4] if dx else b[:4, :]
            error = int(np.max(np.abs(first.astype(int) - second.astype(int))))
            assert error == 0, (x, y, dx, dy, error)
            seams.append(error)
    result = dict(tiles=tiles, layer_bindings=report['layer_bindings'], source_layers=parameters,
                  static_basecolour_bake=True, tile_seams_checked=len(seams), max_seam_rgb_difference=max(seams),
                  region_metres=[2016, 2016], effective_pixels_per_metre=RESOLUTION / TILE_METRES,
                  shader_conventions=dict(blend='Overlay ID=byte0>>3; primary ID=byte1>>3; UNORM3 overlay weight=(byte0&7)/7',
                                          uv='Source TillingParameter interpreted as repeats/metre in UE world XY',
                                          pixel_centres='Clipmap 1m grid; source sample at (world_m - 0.5)',
                                          independently_game_render_verified=False),
                  omitted_shader_effects=['distance-dependent random flipping and translation', 'wetness',
                                          'height-based blend', 'normal and roughness reconstruction', 'game lighting'],
                  original_scene_overwritten=False)
    (OUT / 'ground-bake-report.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print('COMPLETE', len(tiles), 'seams', len(seams), 'max_difference', max(seams), flush=True)


if __name__ == '__main__':
    main()
