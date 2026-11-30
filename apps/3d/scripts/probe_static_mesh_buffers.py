"""Find bounded, structurally validated UE/DeltaForce static mesh render buffers.

This is not a complete package/level loader. Anonymous render buffers do not
establish the corresponding object name or its original world transform.
"""
import argparse
import collections
import json
from pathlib import Path
import re
import struct

import numpy as np


ROOT = Path(__file__).resolve().parents[1] / 'resources' / 'backup-20261109111225'
SIGNATURE = re.compile(rb'\x0c\x00\x00\x00(.{4})\x0c\x00\x00\x00\1', re.DOTALL)


def read_buffer(data, offset, *, allow_extended_layout=False):
    pos = offset

    def number(fmt='i'):
        nonlocal pos
        n = struct.calcsize('<' + fmt)
        if pos + n > len(data):
            raise ValueError('Truncated numeric field')
        result = struct.unpack_from('<' + fmt, data, pos)[0]
        pos += n
        return result

    def skip(n):
        nonlocal pos
        if n < 0 or pos + n > len(data):
            raise ValueError('Buffer extends outside source')
        pos += n

    def boolean():
        result = number()
        if result not in (0, 1):
            raise ValueError('Invalid boolean')
        return result

    def flags():
        general, special = number('B'), number('B')
        if general > 3 or special > 63:
            raise ValueError('Invalid strip flags')
        return general, special

    stride, count, bulk_stride, bulk_count = [number() for _ in range(4)]
    if stride != 12 or bulk_stride != 12 or count != bulk_count or not 3 <= count <= 1000000:
        raise ValueError('Invalid position buffer header')
    vertex_offset = pos
    skip(count * 12)
    vertices = np.frombuffer(data, dtype='<f4', count=count * 3, offset=vertex_offset).reshape((-1, 3))
    if not np.isfinite(vertices).all() or np.abs(vertices).max() > 1e8:
        raise ValueError('Invalid position data')
    vmin, vmax = vertices.min(axis=0), vertices.max(axis=0)
    if np.max(vmax - vmin) < 0.001:
        raise ValueError('Degenerate position buffer')
    general, _ = flags()
    uv_channels, vertex_count = number(), number()
    full_uv, high_tangent = boolean(), boolean()
    # DeltaForce stores a small layout/usage field here, not always an FBool.
    # Keep legacy validation strict; expanded scans additionally allow observed 2.
    drop_normals = number()
    if drop_normals not in ((0, 1, 2) if allow_extended_layout else (0, 1)):
        raise ValueError('Invalid vertex layout field')
    if general & 2 or vertex_count != count or not 1 <= uv_channels <= 8:
        raise ValueError('Position/vertex buffer metadata mismatch')
    tangent_size, tangent_count = number(), number()
    if tangent_size != (16 if high_tangent else 8) or tangent_count != count:
        raise ValueError('Invalid tangent bulk header')
    skip(tangent_size * tangent_count)
    uv_size, uv_count = number(), number()
    if uv_size != (8 if full_uv else 4) or uv_count not in (count * uv_channels, (count + uv_channels % 2) * uv_channels):
        raise ValueError('Invalid UV bulk header')
    skip(uv_size * uv_count)
    color_general, _ = flags()
    color_stride, color_count = number(), number()
    if color_count not in (0, count) or color_stride not in (0, 4):
        raise ValueError('Invalid color metadata')
    if color_count and not color_general & 2:
        element_size, element_count = number(), number()
        if element_size != 4 or element_count != color_count:
            raise ValueError('Invalid color bulk header')
        skip(element_size * element_count)
    is32 = boolean()
    index_element_size, index_bytes = number(), number()
    index_stride = 4 if is32 else 2
    if index_element_size != 1 or index_bytes <= 0 or index_bytes % (3 * index_stride):
        raise ValueError('Invalid triangle index header')
    index_offset = pos
    skip(index_bytes)
    indices = np.frombuffer(data, dtype='<u4' if is32 else '<u2', count=index_bytes // index_stride, offset=index_offset).reshape((-1, 3))
    if indices.max() >= count:
        raise ValueError('Triangle references vertex outside buffer')
    usable = np.all(np.roll(indices, 1, axis=1) != indices, axis=1)
    if usable.mean() < 0.9:
        raise ValueError('Too many degenerate triangles')
    return {'buffer_offset': offset, 'buffer_end': pos, 'vertex_offset': vertex_offset,
            'vertex_count': count, 'index_offset': index_offset, 'index_stride': index_stride,
            'triangle_count': len(indices), 'uv_channels': uv_channels,
            'bounds_min_cm': vmin.astype(float).tolist(), 'bounds_max_cm': vmax.astype(float).tolist(),
            'extent_cm': (vmax - vmin).astype(float).tolist(), 'drop_normals': drop_normals}


def scan(directory):
    accepted, errors = [], collections.Counter()
    raw_candidates = 0
    for source in sorted(directory.glob('*.bin')):
        data = source.read_bytes()
        for match in SIGNATURE.finditer(data):
            raw_candidates += 1
            try:
                result = read_buffer(data, match.start())
                result['source'] = source.name
                accepted.append(result)
            except (ValueError, struct.error) as error:
                errors[str(error)] += 1
    report = {'directory': str(directory), 'candidate_count': raw_candidates,
              'validated_buffers': len(accepted), 'source_files': len({r['source'] for r in accepted}),
              'errors': dict(errors), 'buffers': accepted,
              'world_transforms_recovered': False, 'object_names_recovered': False}
    (directory / 'static-buffer-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in report.items() if k != 'buffers'}, indent=2))
    print(json.dumps({'largest_by_extent': sorted(accepted, key=lambda r: np.linalg.norm(r['extent_cm']), reverse=True)[:8]}, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', choices=('known-mesh-samples', 'plain-chunk82', 'plain-chunk80', 'plain-chunk139'), default='plain-chunk82')
    scan(ROOT / parser.parse_args().directory)


if __name__ == '__main__':
    main()
