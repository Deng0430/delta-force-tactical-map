"""Add verified highest-source Blueprint structures to an immutable height pack.

The earlier, independently audited terrain and model samples are retained. Only
tiles intersecting new source geometry are sampled; old maps are never rebaked
from a low-detail preview. This does not claim full game collision completeness.
"""
import argparse
import base64
import collections
import copy
from functools import lru_cache
import gzip
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import shutil
import struct
import sys
import tempfile

sys.dont_write_bytecode = True
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('surface_baker', ROOT/'scripts/generate-trench-surface-heights.py')
baker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(baker)


def load(path):
    return json.loads(path.read_text('utf-8'))


def require(ok, message):
    if not ok:
        raise ValueError(message)


def decode_tile(folder, record, cols, rows, size):
    x, y = record['x'], record['y']
    require(record['file'] == f'{x}_{y}.json', 'Unsafe tile filename')
    data = (folder/record['file']).read_bytes()
    require(len(data) == record['bytes'], 'Envelope length mismatch')
    envelope = json.loads(data)
    require(envelope['format'] == 'deltaforce-map-surface-tile' and envelope['version'] == 1
            and envelope['encoding'] == 'gzip-base64', 'Invalid tile transport')
    compressed = base64.b64decode(envelope['data'], validate=True)
    require(len(compressed) == record['compressedBytes'], 'Compressed length mismatch')
    raw = gzip.decompress(compressed)
    require(len(raw) == record['rawBytes'] and hashlib.sha256(raw).hexdigest() == record['rawSha256'],
            'Base tile checksum mismatch')
    magic, w, h, count, nodes = struct.unpack_from('<4sHHII', raw)
    require(magic == b'MSF1' and w == min(size, cols-x*size) and h == min(size, rows-y*size)
            and nodes == (w+1)*(h+1), 'Invalid tile dimensions')
    require(16+(nodes+w*h+1+count)*4 == len(raw), 'Invalid binary layout')
    ground = np.frombuffer(raw, '<f4', nodes, 16).reshape(h+1, w+1)
    offsets = np.frombuffer(raw, '<u4', w*h+1, 16+nodes*4)
    heights = np.frombuffer(raw, '<i4', count, 16+(nodes+w*h+1)*4)
    require(np.isfinite(ground).all() and offsets[0] == 0 and offsets[-1] == count
            and np.all(offsets[1:] >= offsets[:-1]), 'Invalid source samples')
    if len(heights) > 1:
        within_cell = np.ones(len(heights)-1, bool)
        boundaries = offsets[(offsets > 0) & (offsets < len(heights))].astype(np.int64)-1
        within_cell[boundaries] = False
        require(np.all(np.diff(heights.astype(np.int64))[within_cell] <= 0),
                'Base surface layers not descending')
    return w, h, ground, offsets, heights


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--map', choices=('ascent', 'flashpoint', 'stormeye'), required=True, dest='map_id')
    p.add_argument('--base-pack', type=Path, required=True)
    p.add_argument('--supplement', type=Path, action='append', required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--max-layers', type=int, default=64)
    p.add_argument('--calibration-file', type=Path, default=ROOT/'src/config/mapMetricCalibration.json')
    a = p.parse_args()
    output, base = a.output.resolve(), a.base_pack.resolve()
    require(not output.exists(), 'Generated versions are immutable; choose a new output directory')
    require(any(output.is_relative_to(r) and output != r for r in (ROOT/'public/maps', ROOT/'tmp')),
            'Output must be under workspace public/maps or tmp')
    require(1 <= a.max_layers <= 128, 'Invalid layer capacity')
    m = load(base/'manifest.json')
    c = load(a.calibration_file)['maps'][a.map_id]
    plane = np.asarray(c.get('worldToMapPlaneFromBlender', [[1, 0], [0, 1]]), np.float64)
    require(np.array_equal(plane@plane.T, np.eye(2)) and np.linalg.det(plane) == 1,
            'Unverified map rotation')
    extent = np.abs(plane)@np.asarray(c['worldExtentXYcm'], np.float64)*.02
    cols, rows = map(math.ceil, extent)
    scale = extent/np.asarray(c['mapUnitsXY'])
    center = plane@np.asarray([c['worldCenterXYcm'][0]/100, -c['worldCenterXYcm'][1]/100])
    origin = center+[-extent[0]/2, extent[1]/2]
    require(m['format'] == 'deltaforce-map-surfaces' and m['version'] == 2
            and m['tileEncoding'] == 'gzip-base64' and m['mapId'] == a.map_id
            and m['sourcePlatform'] == 'pc' and m['tileUrl'] in (c['tileUrl'], c['surfaceReferenceTileUrl'])
            and m['columns'] == cols and m['rows'] == rows and m['tileSize'] == 64
            and m['stepMeters'] == 1 and m['metersPerMapUnit'] == scale[0] == scale[1]
            and m['mapBounds'] == dict(west=0, east=256, north=0, south=-256)
            and m['sourceNote'] == 'PC原始静态模型参考高度；未独立核验手游几何。'
            and m['modelHeightQuantizationMeters'] == .01 and m['surfaceMergeToleranceMeters'] == .12
            and m['terrainMergeToleranceMeters'] == .15 and m['maxSurfaceSlopeDegrees'] == 70
            and np.array_equal(m['worldToMapPlaneFromBlender'], plane)
            and np.allclose(m['samplingOriginAlignedMeters'], origin, atol=1e-9, rtol=0),
            'Base pack does not match independent calibration/source contract')
    size = m['tileSize']
    expected = {(x, y) for y in range(math.ceil(rows/size)) for x in range(math.ceil(cols/size))}
    require(len(m['tiles']) == len(expected)
            and {(t['x'], t['y']) for t in m['tiles']} == expected, 'Incomplete/duplicate base tiles')
    sources, provenance, bins, seen = [], [], collections.defaultdict(list), set()
    skipped = collections.Counter()

    @lru_cache(maxsize=24)
    def geometry(source_index, mesh_id):
        directory, by_id = sources[source_index]
        info = by_id[mesh_id]
        with np.load(directory/info['geometry'], allow_pickle=False) as data:
            vertices, faces = data['vertices'].astype(np.float64), data['faces'].astype(np.int32)
        require(vertices.ndim == 2 and vertices.shape[1] == 3 and np.isfinite(vertices).all()
                and faces.ndim == 2 and faces.shape[1] == 3 and len(faces) > 0
                and faces.min() >= 0 and faces.max() < len(vertices), 'Invalid highest-source mesh')
        require(len(vertices) == info['buffer']['vertex_count'] and len(faces) == info['buffer']['triangle_count'],
                'NPZ geometry count differs from declared highest-source buffer')
        return vertices, faces

    for directory in a.supplement:
        directory = directory.resolve()
        assembly_path, mesh_path = directory/'assembly-manifest.json', directory/'mesh-manifest.json'
        assembly, meshes = load(assembly_path), load(mesh_path)
        require(not assembly['failures'] and not meshes['failures']
                and assembly['source_platform'].lower() == 'pc'
                and assembly.get('mapId') == meshes.get('mapId') == a.map_id,
                'Incomplete/unexpected supplemental source or wrong map')
        by_id = {v['id']: v for v in meshes['meshes']}
        require(len(by_id) == len(meshes['meshes']), 'Duplicate mesh identity')
        for mesh in by_id.values():
            require(mesh['buffer']['vertex_count'] == max(v['vertex_count'] for v in mesh['all_validated_lods']),
                    'Measurement requires highest-source geometry, not preview LOD')
            require((directory/mesh['geometry']).resolve().is_relative_to(directory), 'Unsafe geometry path')
        index = len(sources)
        sources.append((directory, by_id))
        provenance.append(dict(assembly=baker.sha256(assembly_path), meshes=baker.sha256(mesh_path),
                               sourceInstances=len(assembly['instances']),
                               recoveredStructureInstances=assembly.get('structure_instances_recovered', len(assembly['instances']))))
        for item in assembly['instances']:
            if item['render_role'] != 'source_geometry' or baker.EXCLUDE.search(item['asset']):
                skipped['non_surface_reference'] += 1
                continue
            require(item['mesh_id'] in by_id, 'Missing supplemental mesh')
            matrix = np.asarray(item['matrix_blender'], np.float64)
            require(matrix.shape == (4, 4) and np.isfinite(matrix).all()
                    and abs(np.linalg.det(matrix[:3, :3])) > 1e-10, 'Invalid instance transform')
            identity = (item['asset'], tuple(np.round(matrix.ravel(), 5)))
            if identity in seen:
                skipped['duplicate_supplement'] += 1
                continue
            seen.add(identity)
            vertices, _ = geometry(index, item['mesh_id'])
            low, high = vertices.min(axis=0), vertices.max(axis=0)
            source_corners = np.array([[x, y, z] for x in (low[0], high[0]) for y in (low[1], high[1])
                                       for z in (low[2], high[2])])
            world_corners = source_corners@matrix[:3, :3].T+matrix[:3, 3]
            low, high = world_corners.min(axis=0), world_corners.max(axis=0)
            require(np.allclose(item['world_bounds'], [low, high], atol=1e-4, rtol=0),
                    'Declared world bounds disagree with actual source geometry/transform')
            corners = np.array([[x, y] for x in (low[0], high[0]) for y in (low[1], high[1])])@plane.T
            lo, hi = corners.min(axis=0), corners.max(axis=0)
            left, right = math.floor((lo[0]-origin[0])/size), math.floor((hi[0]-origin[0])/size)
            top, bottom = math.floor((origin[1]-hi[1])/size), math.floor((origin[1]-lo[1])/size)
            keys = [(x, y) for y in range(max(0, top), min(math.ceil(rows/size)-1, bottom)+1)
                    for x in range(max(0, left), min(math.ceil(cols/size)-1, right)+1)]
            if not keys:
                skipped['outside_basemap'] += 1
            for key in keys:
                bins[key].append((index, item))

    stats = collections.Counter()
    tiles, borders = [], {}
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix='.blueprint-height-update-') as temporary:
        staging = Path(temporary)/'data'
        staging.mkdir()
        for record in sorted(m['tiles'], key=lambda value: (value['y'], value['x'])):
            x, y = key = (record['x'], record['y'])
            w, h, ground, offsets, old = decode_tile(base, record, cols, rows, size)
            # All shared terrain nodes must match bit-for-bit before reuse.
            for neighbor, our, theirs in (((x-1, y), ground[:, 0], 'right'), ((x, y-1), ground[0], 'bottom')):
                if neighbor in borders:
                    require(np.array_equal(our, borders[neighbor][theirs]), 'Base terrain seam mismatch')
            borders[key] = dict(right=ground[:, -1].copy(), bottom=ground[-1].copy())
            old_counts = np.diff(offsets).reshape(h, w)
            require(old_counts.max(initial=0) <= a.max_layers, 'Base layers exceed selected capacity')
            changed = False
            if key in bins:
                heights = np.full((h, w, a.max_layers), np.nan, np.float32)
                counts = old_counts.astype(np.uint16)
                for cell in np.flatnonzero(old_counts.ravel()):
                    heights[cell//w, cell%w, :old_counts.ravel()[cell]] = old[offsets[cell]:offsets[cell+1]]/100
                overflow = np.zeros((h, w), bool)
                for source_index, item in sorted(bins[key], key=lambda pair: (pair[0], pair[1]['mesh_id'], pair[1]['id'])):
                    vertices, faces = geometry(source_index, item['mesh_id'])
                    matrix = np.asarray(item['matrix_blender'], np.float64)
                    world = np.ascontiguousarray(vertices@matrix[:3, :3].T+matrix[:3, 3])
                    world[:, :2] = world[:, :2]@plane.T
                    handedness = 1.0 if np.linalg.det(matrix[:3, :3]) > 0 else -1.0
                    baker.rasterize(world, faces, handedness, origin[0]+x*size, origin[1]-y*size,
                                    1.0, ground, heights, counts, overflow, True)
                require(not overflow.any(), 'Additional surfaces exceed capacity; never silently discard layers')
                new_offsets = np.r_[0, np.cumsum(counts.ravel(), dtype=np.uint32)].astype('<u4')
                valid = np.arange(a.max_layers)[None, None, :] < counts[:, :, None]
                new_heights = np.rint(heights[valid]*100).astype('<i4')
                changed = not (np.array_equal(new_offsets, offsets) and np.array_equal(new_heights, old))
                changed_cells = 0
                for cell in range(w*h):
                    previous, after = old[offsets[cell]:offsets[cell+1]], new_heights[new_offsets[cell]:new_offsets[cell+1]]
                    require(len(after) >= len(previous), 'An existing surface was lost')
                    require(np.isin(previous, after).all(), 'An existing encoded sample was shifted or lost')
                    changed_cells += not np.array_equal(previous, after)
                stats['changedCells'] += changed_cells
                offsets, old = new_offsets, new_heights
            if changed:
                raw = struct.pack('<4sHHII', b'MSF1', w, h, len(old), ground.size)
                raw += ground.astype('<f4').tobytes()+offsets.tobytes()+old.tobytes()
                compressed = gzip.compress(raw, compresslevel=9, mtime=0)
                encoded = baker.encode_tile(compressed)
                (staging/record['file']).write_bytes(encoded)
                tiles.append(dict(x=x, y=y, file=record['file'], bytes=len(encoded), compressedBytes=len(compressed),
                                  rawBytes=len(raw), rawSha256=hashlib.sha256(raw).hexdigest()))
                stats['changedTiles'] += 1
            else:
                shutil.copyfile(base/record['file'], staging/record['file'])
                tiles.append(record)
                stats['unchangedTiles'] += 1
            layer_counts = np.diff(offsets)
            stats['cellsWithModelSurfaces'] += np.count_nonzero(layer_counts)
            stats['modelSurfaceSamples'] += len(old)
            stats['maxLayersAtCell'] = max(stats['maxLayersAtCell'], int(layer_counts.max(initial=0)))
        manifest = copy.deepcopy(m)
        manifest['tileUrl'] = c['tileUrl']
        manifest['tiles'] = tiles
        manifest['sourceHashes']['supplements'] += provenance
        manifest['incrementalUpdate'] = dict(
            revision='blueprint-structures-20261112', baseManifestSha256=baker.sha256(base/'manifest.json'),
            terrainSamplesBitwisePreserved=True, baseTileIntegrityVerified=True,
            baseSourceHighestLodSamplesRetained=True, addedGeometryHighestSourceLod=True,
            baseEncodedSampleValuesPreserved=True, oldEncodedSampleRetentionToleranceMeters=0,
            newSourceToQuantizedSampleToleranceMeters=.125,
            mergePolicy='Keep original sample anchors; never chain-shift a prior surface while merging additions.',
            changedTiles=int(stats['changedTiles']), unchangedTiles=int(stats['unchangedTiles']),
            changedCells=int(stats['changedCells']), eligibleAdditionalInstances=len(seen), skipped=dict(skipped),
            note='Verified static Blueprint template components added; not a claim of complete game-level collision.')
        manifest['statistics'].update({k: int(stats[k]) for k in
                                      ('cellsWithModelSurfaces', 'modelSurfaceSamples', 'maxLayersAtCell')})
        manifest['statistics']['tileBytes'] = sum(t['bytes'] for t in tiles)
        manifest['statistics']['sourceInstances'] += sum(v['sourceInstances'] for v in provenance)
        manifest['statistics']['sampledInstances'] += len({(i, item['id']) for values in bins.values() for i, item in values})
        (staging/'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':'))+'\n', 'utf-8')
        os.rename(staging, output)
    print(json.dumps(dict(output=str(output), **manifest['incrementalUpdate'], statistics=manifest['statistics']),
                     ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
