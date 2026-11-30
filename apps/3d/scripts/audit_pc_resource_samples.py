"""Validate PC mesh samples and export three anonymous geometry proofs as OBJ."""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import re
import struct

import numpy as np

from probe_static_mesh_buffers import SIGNATURE, read_buffer


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True)
    args = parser.parse_args()
    root = args.directory.resolve()
    inspection = json.loads((root / 'inspection-report.json').read_text(encoding='utf-8'))
    buffers = []
    errors = collections.Counter()
    formats = collections.Counter()
    for pak in inspection['paks']:
        for item in pak['samples']:
            if 'error' in item:
                continue
            data = (root / item['output']).read_bytes()
            if hashlib.sha256(data).hexdigest() != item['sha256']:
                raise ValueError('Sample hash changed: ' + item['output'])
            formats.update(x[:-1].decode('ascii') for x in re.findall(rb'PF_[A-Za-z0-9_]+\x00', data))
            for match in SIGNATURE.finditer(data):
                try:
                    buffers.append({'pak': pak['pak'], 'source': item['output'],
                                    'source_sha256': item['sha256'],
                                    **read_buffer(data, match.start(), allow_extended_layout=True)})
                except (ValueError, struct.error) as error:
                    errors[str(error)] += 1
    best = {}
    for buffer in buffers:
        if buffer['source'] not in best or buffer['vertex_count'] > best[buffer['source']]['vertex_count']:
            best[buffer['source']] = buffer
    exports = []
    destination = root / 'mesh-proofs'
    destination.mkdir(exist_ok=True)
    for number, buffer in enumerate(sorted(best.values(), key=lambda b: b['source'])[:3]):
        data = (root / buffer['source']).read_bytes()
        vertices = np.frombuffer(data, dtype='<f4', count=buffer['vertex_count'] * 3,
                                 offset=buffer['vertex_offset']).reshape(-1, 3) / 100
        triangles = np.frombuffer(data, dtype='<u4' if buffer['index_stride'] == 4 else '<u2',
                                  count=buffer['triangle_count'] * 3,
                                  offset=buffer['index_offset']).reshape(-1, 3)
        filename = destination / f'anonymous-pc-mesh-{number + 1:02}.obj'
        with filename.open('w', encoding='ascii', newline='\n') as handle:
            handle.write('# PC source geometry proof; local coordinates in meters, Z up.\n')
            handle.write('# Anonymous object; original placement and materials are unresolved.\n')
            for x, y, z in vertices:
                handle.write(f'v {x:.9g} {y:.9g} {z:.9g}\n')
            for a, b, c in triangles:
                handle.write(f'f {int(a) + 1} {int(b) + 1} {int(c) + 1}\n')
        # Check the written geometry, including single-precision round trip.
        parsed_vertices = []
        parsed_faces = []
        for line in filename.read_text(encoding='ascii').splitlines():
            if line.startswith('v '):
                parsed_vertices.append([float(x) for x in line.split()[1:]])
            elif line.startswith('f '):
                parsed_faces.append([int(x) - 1 for x in line.split()[1:]])
        if not (np.array_equal(np.asarray(parsed_vertices, dtype=np.float32), vertices)
                and np.array_equal(np.asarray(parsed_faces), triangles)):
            raise ValueError('OBJ round trip changed source geometry')
        exports.append({'output': str(filename.relative_to(root)), **buffer,
                        'units': 'meters', 'z_up': True,
                        'material_binding_recovered': False,
                        'world_transform_recovered': False,
                        'obj_geometry_round_trip_verified': True})
    report = {'validated_mesh_lod_buffers': len(buffers), 'source_files': len(best),
              'texture_format_markers': dict(formats), 'rejected_candidates': dict(errors),
              'buffers': buffers, 'obj_proofs': exports,
              'scope': 'verified_samples_only_not_full_map_recovery'}
    (root / 'sample-buffer-report.json').write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in report.items() if k != 'buffers'}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
