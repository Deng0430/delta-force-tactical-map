"""Export verified render buffers for inspection, without inventing placement."""
import hashlib
import json
from pathlib import Path

import numpy as np

from probe_static_mesh_buffers import read_buffer


BASE = Path(__file__).resolve().parents[1]
SOURCE = BASE / 'resources' / 'backup-20261109111225' / 'plain-chunk82'
OUT = BASE / 'resources' / 'cracked-source-data'


def main():
    OUT.mkdir(exist_ok=True)
    geometry_dir = OUT / 'geometry'
    geometry_dir.mkdir(exist_ok=True)
    report = json.loads((SOURCE / 'static-buffer-report.json').read_text(encoding='utf-8'))
    best = {}
    for buffer in report['buffers']:
        # One highest-vertex-count LOD per source record. Other source records may
        # still be streaming LODs of the same unknown asset; don't call these unique assets.
        if buffer['source'] not in best or buffer['vertex_count'] > best[buffer['source']]['vertex_count']:
            best[buffer['source']] = buffer
    meshes, seen = [], set()
    for buffer in best.values():
        data = (SOURCE / buffer['source']).read_bytes()
        if read_buffer(data, buffer['buffer_offset']) != {k: v for k, v in buffer.items() if k != 'source'}:
            raise ValueError('Source buffer no longer matches validation report')
        vertices = np.frombuffer(data, dtype='<f4', count=buffer['vertex_count'] * 3, offset=buffer['vertex_offset']).reshape((-1, 3)).copy()
        faces = np.frombuffer(data, dtype='<u4' if buffer['index_stride'] == 4 else '<u2', count=buffer['triangle_count'] * 3, offset=buffer['index_offset']).reshape((-1, 3)).astype(np.uint32)
        digest = hashlib.sha256(vertices.tobytes() + faces.tobytes()).hexdigest()
        if digest in seen:
            continue
        seen.add(digest)
        name = buffer['source'].removesuffix('.bin')
        # UE -> Blender: cm to metres, reflect Y and winding, preserve source origin.
        vertices *= np.array([0.01, -0.01, 0.01], dtype=np.float32)
        faces = faces[:, [0, 2, 1]]
        tri = vertices[faces]
        normals = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        areas = np.linalg.norm(normals, axis=1)
        axis_aligned = np.max(np.abs(normals), axis=1) / np.maximum(areas, 1e-12) > 0.995
        axis_area_fraction = float(areas[axis_aligned].sum() / max(areas.sum(), 1e-12))
        filename = name + '.npz'
        np.savez_compressed(geometry_dir / filename, vertices=vertices, faces=faces)
        meshes.append({**buffer, 'id': name, 'geometry': 'geometry/' + filename,
                       'bounds_min_m': vertices.min(axis=0).astype(float).tolist(),
                       'bounds_max_m': vertices.max(axis=0).astype(float).tolist(),
                       'geometry_sha256': digest, 'original_name': None,
                       'axis_aligned_surface_area_fraction': axis_area_fraction,
                       'source_coordinates_only': True})

    baked, local = [], []
    for mesh in meshes:
        low, high = np.array(mesh['bounds_min_m']), np.array(mesh['bounds_max_m'])
        center, size = (low + high) / 2, high - low
        if np.max(np.abs(center[:2])) > 200 and np.max(np.abs(center[:2])) < 3000 and max(size) < 400:
            baked.append(mesh['id'])
        if np.max(np.abs(center[:2])) < 200 and 6 < max(size) < 150 and min(size) > 1 and mesh['triangle_count'] >= 50 and mesh['axis_aligned_surface_area_fraction'] > 0.65:
            local.append(mesh)
    # Axis-aligned surface/size-selected inspection gallery, NOT semantic proof
    # that an object is a building, and explicitly NOT the level's placement.
    local.sort(key=lambda m: np.prod(np.sort(np.array(m['bounds_max_m']) - m['bounds_min_m'])[-2:]), reverse=True)
    gallery = [m['id'] for m in local[:24]]
    manifest = {'source': str(SOURCE), 'mesh_buffer_count': report['validated_buffers'],
                'one_lod_per_source_after_exact_dedup': len(meshes),
                'coordinate_conversion': 'UE cm (x,y,z) -> Blender m (x,-y,z); reverse triangle winding',
                'baked_layout_candidates': baked, 'gallery': gallery, 'meshes': meshes,
                'complete_level': False, 'asset_name_to_mesh_link_verified': False,
                'note': 'Raw render buffers are real resource geometry. Gallery placement is artificial. '
                        'Baked-layout candidates preserve original vertices but actor transforms are unverified.'}
    (OUT / 'mesh-manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in manifest.items() if k not in ('meshes', 'gallery', 'baked_layout_candidates')}, indent=2))
    print(json.dumps({'baked_layout_candidates': len(baked), 'gallery': len(gallery)}))


if __name__ == '__main__':
    main()
