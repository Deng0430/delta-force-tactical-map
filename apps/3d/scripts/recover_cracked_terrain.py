"""Recover the plaintext Cracked CDLOD heightfield with structural/seam checks.

The CDLOD node layout is inferred from the resource's own quadtree, dimensions,
byte offsets, stored min/max heights, and matching component parameters.
No flat ground, guessed heights, game code execution or decryption is used.
"""
import collections
import json
from pathlib import Path
import struct

import numpy as np


BASE = Path(__file__).resolve().parents[1]
SOURCE = BASE / 'resources' / 'backup-20261109111225' / 'plain-chunk82'
OUT = BASE / 'resources' / 'cracked-source-data'


def bulk(record):
    files = list(SOURCE.glob(f'record-{record:05}-*.bin'))
    if len(files) != 1:
        raise ValueError('Expected one source record')
    data = files[0].read_bytes()
    flags, count, byte_count, stored_offset = struct.unpack_from('<IIIq', data)
    if flags != 64 or count != byte_count or len(data) != byte_count + 24 or data[-4:] != b'\xc1\x83\x2a\x9e':
        raise ValueError('Bulk header/end marker mismatch')
    return data[20:-4], files[0].name


def main():
    metadata = json.loads((SOURCE / 'package-metadata.json').read_text(encoding='utf-8'))
    package = next(p for p in metadata['packages'] if p['record'] == 11078)
    component = next(e for e in package['exports'] if e['class'] == '/Script/Landscape.CDLODComponent')
    properties = {p['name']: p.get('value') for p in component['properties']}
    bias = properties['HeightBiasInLocalSpace']
    scale = properties['HeightScaleInLocalSpace']
    root_bounds = properties['LandscapePositionAndSize']
    if root_bounds != [0.0, -201600.0, 201600.0, 201600.0] or properties['RelativeScale3D'] != [100, 100, 100]:
        raise ValueError('Unexpected landscape component dimensions/scale')
    header, header_source = bulk(11040)
    if struct.unpack_from('<6Q', header) != (48, 52, 100, 524256, 524356, 0):
        raise ValueError('Unexpected CDLOD table spans')
    if len(header) != 100 + 5461 * 96:
        raise ValueError('Unexpected quadtree size')
    nodes_i = np.frombuffer(header, dtype='<i4', offset=100).reshape(-1, 24)
    nodes_f = np.frombuffer(header, dtype='<f4', offset=100).reshape(-1, 24)
    coarse, coarse_source = bulk(11038)
    fine = {}
    fine_sources = {}
    for x in range(4):
        for y in range(4):
            fine[x, y], fine_sources[f'{x},{y}'] = bulk(11042 + (x * 4 + y) * 2)
    if collections.Counter(nodes_i[:, 20].tolist()) != {0: 4096, 1: 1024, 2: 256, 3: 64, 4: 16, 5: 4, 6: 1}:
        raise ValueError('Not a complete depth-six quadtree')

    height_sum = np.zeros((2017, 2017), dtype=np.float64)
    coverage = np.zeros((2017, 2017), dtype=np.uint8)
    lower = np.full((2017, 2017), np.inf, dtype=np.float32)
    upper = np.full((2017, 2017), -np.inf, dtype=np.float32)
    spans = collections.defaultdict(list)
    node_errors = []
    leaf_errors = []
    parent_errors = []
    payload_bytes = 0
    for index, (n, f) in enumerate(zip(nodes_i, nodes_f)):
        children, parent, lod = n[:4], int(n[4]), int(n[20])
        if lod:
            if not np.all((children >= 0) & (children < len(nodes_i))):
                raise ValueError('Invalid child pointers')
            if any(nodes_i[c, 4] != index or nodes_i[c, 20] != lod - 1 for c in children):
                raise ValueError('Invalid child-parent / LOD relationship')
        elif not np.all(children == -1):
            raise ValueError('Unexpected leaf children')
        if index and (parent < 0 or parent >= index):
            raise ValueError('Invalid parent')
        rx, ry, width, height = map(int, f[12:16])
        if list(f[12:16]) != [rx, ry, width, height] or not 1 <= width <= 33 or not 1 <= height <= 33:
            raise ValueError('Invalid node pixel rectangle')
        key = 'coarse' if lod >= 3 else (int(n[18]), int(n[19]))
        payload = coarse if lod >= 3 else fine[key]
        byte_offset = int(n[16])
        byte_size = (width + 2) * (height + 2) * 4
        if byte_offset < 0 or byte_offset + byte_size > len(payload):
            raise ValueError('Height patch outside bulk data')
        spans[str(key)].append((byte_offset, byte_size))
        pixels = np.frombuffer(payload, dtype=np.uint8, count=byte_size, offset=byte_offset).reshape(height + 2, width + 2, 4)[1:-1, 1:-1]
        encoded = pixels[:, :, 0].astype(np.uint16) * 256 + pixels[:, :, 1]
        heights = (encoded.astype(np.float64) - 32768) / (128.0 * scale) + bias
        # Stored zero texels in outer coarse nodes are outside the valid terrain.
        valid = np.any(pixels != 0, axis=-1)
        observed_low, observed_high = float(heights[valid].min()), float(heights[valid].max())
        stored_low, stored_high = map(float, f[21:23])
        # Coarse LODs need only remain inside the fine min/max; leaves should reach it.
        overshoot = max(stored_low - observed_low, observed_high - stored_high, 0)
        node_errors.append(overshoot)
        if lod == 0:
            leaf_errors.append(max(abs(stored_low - observed_low), abs(stored_high - observed_high)))
            x0 = float(f[5] - f[8] + rx)
            y0 = float(f[6] - f[9] + ry)
            if abs(x0 - round(x0)) > 1e-5 or abs(y0 - round(y0)) > 1e-5:
                raise ValueError('Nonintegral leaf-grid coordinates')
            ix, iy = round(x0), round(y0) + 2016
            if not (0 <= ix <= 2016 and 0 <= iy <= 2016 and ix + width <= 2017 and iy + height <= 2017) or not valid.all():
                raise ValueError('Invalid leaf coverage')
            region = np.s_[iy:iy + height, ix:ix + width]
            height_sum[region] += heights
            coverage[region] += 1
            lower[region] = np.minimum(lower[region], heights)
            upper[region] = np.maximum(upper[region], heights)
        payload_bytes += byte_size

    # Every byte in the 17 data bulks must be claimed once; validates byte layout.
    for key, intervals in spans.items():
        end = 0
        for offset, size in sorted(intervals):
            if offset != end:
                raise ValueError(f'Gap/overlap in height payload {key}')
            end = offset + size
        limit = len(coarse) if key == 'coarse' else len(fine[tuple(map(int, key.strip('()').split(',')))])
        if end != limit:
            raise ValueError('Height payload tail not explained')
    if not np.all(coverage):
        raise ValueError('Terrain grid contains uncovered samples')
    seam_error = float(np.max(upper - lower))
    if seam_error > 0.0021 or max(node_errors) > 0.02 or max(leaf_errors) > 0.025:
        raise ValueError(f'Height validation failed: seam={seam_error}, bounds={max(node_errors)}, leaf={max(leaf_errors)}')
    heights = (height_sum / coverage).astype(np.float32)
    OUT.mkdir(exist_ok=True)
    np.savez_compressed(OUT / 'terrain-heightfield.npz', height_m=heights, coverage=coverage,
                        x_m=np.arange(2017, dtype=np.float32), y_ue_m=np.arange(-2016, 1, dtype=np.float32))
    report = {'source_component_record': 11078, 'header_source': header_source, 'coarse_source': coarse_source,
              'fine_sources': fine_sources, 'source_coordinate_system': 'UE landscape local metres; source component scale is 100 cm per metre',
              'width_m': 2016, 'height_m': 2016, 'source_sample_spacing_m': 1,
              'grid_shape': list(heights.shape), 'sample_count': int(heights.size),
              'min_height_m': float(heights.min()), 'max_height_m': float(heights.max()),
              'quadtree_nodes': len(nodes_i), 'leaf_count': len(leaf_errors),
              'complete_sample_coverage': True, 'coverage_counts': dict(collections.Counter(map(int, coverage.ravel()))),
              'height_payload_bytes_accounted_for': payload_bytes, 'all_payload_spans_verified': True,
              'max_shared_edge_height_difference_m': seam_error,
              'max_height_bounds_overshoot_m': max(node_errors), 'max_leaf_extrema_error_m': max(leaf_errors),
              'height_bias_local': bias, 'height_scale_local': scale,
              'decode_formula': '(R * 256 + G - 32768) / (128 * HeightScaleInLocalSpace) + HeightBiasInLocalSpace',
              'invented_heights': False, 'whole_map_accuracy_independently_verified': False}
    (OUT / 'terrain-recovery-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
