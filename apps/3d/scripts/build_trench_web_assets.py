"""Build a compact, reproducible browser scene from recovered PC Retrowar data.

No game, Blender, network service, or original delivered model is modified.
The only output is public/scene/trench. Geometry is native source LOD geometry;
the browser supplies reusable procedural preview materials. Matrix placements
and 2 m terrain heights come directly from the recovered PC scene.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/build_trench_web_assets.py
"""
from __future__ import annotations

import base64
import collections
import gzip
import hashlib
import json
from pathlib import Path
import struct

import numpy as np
from PIL import Image
from trench_web_materials import MaterialAtlas


ROOT = Path(__file__).resolve().parents[1]
SOURCE_ROOT = ROOT / 'resources/pc-1.101.37119.18/maps/trench'
SOURCE = SOURCE_ROOT / 'source-data'
OUTPUT = ROOT / 'public/scene/trench'
ROTATION = np.array([[1, 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, 0], [0, 0, 0, 1]], dtype=np.float64)
ROTATION_INVERSE = ROTATION.T
WORLD_ORIGIN = np.array([-1025., 0., 1035.])
MATERIALS = [
    dict(id='stone', color='#8a8978', roughness=.98, metalness=0),
    dict(id='concrete', color='#b1ada0', roughness=.94, metalness=0),
    dict(id='sandbag', color='#8d8967', roughness=1, metalness=0),
    dict(id='wood', color='#77705b', roughness=.92, metalness=0),
    dict(id='metal', color='#717d7c', roughness=.66, metalness=.38),
    dict(id='soil', color='#77785d', roughness=1, metalness=0),
    dict(id='fabric', color='#777d62', roughness=1, metalness=0),
    dict(id='roof', color='#8a7567', roughness=.85, metalness=.15),
]


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')


def write_compressed_envelope(path, value):
    """JSON avoids download-manager interception of background .bin/.gz fetches."""
    compressed = gzip.compress(value, compresslevel=9, mtime=0)
    write_json(path, dict(encoding='gzip-base64', rawBytes=len(value),
                         sha256=hashlib.sha256(value).hexdigest(),
                         data=base64.b64encode(compressed).decode('ascii')))
    return dict(compressedBytes=len(compressed), transportBytes=path.stat().st_size)


def read_compressed_envelope(path):
    envelope = load(path)
    assert envelope['encoding'] == 'gzip-base64'
    decoded = gzip.decompress(base64.b64decode(envelope['data'], validate=True))
    assert len(decoded) == envelope['rawBytes']
    assert hashlib.sha256(decoded).hexdigest() == envelope['sha256']
    return decoded


def material_id(asset):
    """Inferred preview categories, deliberately not original shader recovery."""
    lower = asset.lower()
    if any(k in lower for k in ('sandbag', 'blastwall')):
        return 'sandbag'
    if any(k in lower for k in ('roof', 'tiles')):
        return 'roof'
    if any(k in lower for k in ('wood', 'plank', 'log_', 'agricultural', 'trenches')):
        return 'wood'
    if any(k in lower for k in ('cloth', 'fabric', 'clothes', 'bag_', 'tent', 'canvas')):
        return 'fabric'
    if any(k in lower for k in ('road', 'mound', 'soil', 'ground_overlay', 'surface')):
        return 'soil'
    if any(k in lower for k in ('rock', 'rubble', 'macadam', 'stone')):
        return 'stone'
    if any(k in lower for k in ('building', 'wall', 'bridge', 'stair', 'floor', 'concrete', 'pillar')):
        return 'concrete'
    return 'metal'


def choose_lod(mesh):
    # Preserve more structure for architecture and battlefield trench modules.
    limit = 500 if any(word in mesh['asset'].lower() for word in ('building', 'trenches', 'bridge', 'stairs', 'wall')) else 200
    choices = [b for b in mesh['all_validated_lods'] if b['triangle_count'] <= limit]
    return max(choices, key=lambda b: b['triangle_count']) if choices else min(mesh['all_validated_lods'], key=lambda b: b['triangle_count'])


def read_source_geometry(mesh, selected, atlas=None):
    path = SOURCE_ROOT / selected['file']
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != selected['sha256']:
        raise ValueError(f'Changed source geometry: {path}')
    count = selected['vertex_count']
    # Source UE left-handed centimeters -> browser right-handed Y-up meters.
    vertices = np.frombuffer(data, '<f4', count * 3, selected['vertex_offset']).reshape(-1, 3).copy()
    vertices = vertices[:, [0, 2, 1]] * .01
    faces = np.frombuffer(data, '<u4' if selected['index_stride'] == 4 else '<u2',
                          selected['triangle_count'] * 3, selected['index_offset']).reshape(-1, 3).copy()
    canonical = np.sort(faces, axis=1)
    valid = np.all(canonical[:, 1:] != canonical[:, :-1], axis=1)
    faces, canonical = faces[valid], canonical[valid]
    _, first = np.unique(canonical, axis=0, return_index=True)
    faces = faces[np.sort(first)]
    if not len(faces) or np.max(faces) >= count or not np.isfinite(vertices).all():
        raise ValueError(f'Invalid native LOD: {mesh["asset"]}')

    # Source independent TangentZ normals (same validated layout as preparation).
    pos = selected['vertex_offset'] + count * 12
    _, packed_count, _, high_tangent, _ = struct.unpack_from('<5i', data, pos + 2)
    tangent_size, tangent_count = struct.unpack_from('<2i', data, pos + 22)
    assert count == packed_count == tangent_count
    normal_type = '<i2' if high_tangent else 'i1'
    normals = np.frombuffer(data, dtype=normal_type, count=count * 8, offset=pos + 30).reshape(count, 2, 4)[:, 1, :3].astype(np.float32)
    normals /= 32767 if high_tangent else 127
    normals = np.maximum(normals[:, [0, 2, 1]], -1)
    lengths = np.linalg.norm(normals, axis=1)
    if np.any(lengths < .2):
        normals[:] = 0
        triangle_normals = np.cross(vertices[faces[:, 1]]-vertices[faces[:, 0]], vertices[faces[:, 2]]-vertices[faces[:, 0]])
        for column in range(3):
            np.add.at(normals, faces[:, column], triangle_normals)
        lengths = np.linalg.norm(normals, axis=1)
    normals /= np.maximum(lengths[:, None], .00001)
    used, remap = np.unique(faces, return_inverse=True)
    vertices, normals = vertices[used], normals[used]
    faces = remap.reshape(-1, 3)
    normal_bytes = np.clip(np.rint(normals * 127), -127, 127).astype('i1')
    index_type = '<u2' if len(vertices) <= 65535 else '<u4'
    if atlas:
        uv, tiles = atlas.attributes(mesh, selected, data, used, material_id(mesh['asset']))
        return vertices.astype('<f4'), normal_bytes, faces.astype(index_type), uv, tiles
    return vertices.astype('<f4'), normal_bytes, faces.astype(index_type)


def build_terrain():
    source = np.load(SOURCE / 'terrain-heightfield.npz', allow_pickle=False)
    assert np.array_equal(source['x_m'], np.arange(2017))
    assert np.array_equal(source['y_ue_m'], np.arange(-2016, 1))
    # Source array rows are UE Y=-2016..0, hence Blender Y=2016..0.
    heights = source['height_m'][381:1582:2, 425:1626:2].astype('<f4')
    assert heights.shape == (601, 601) and np.isfinite(heights).all()
    coverage = source['coverage'][381:1582:2, 425:1626:2]
    assert np.all(coverage)
    height_offset = float(heights.min())
    packed_heights = np.rint((heights.astype(np.float64) - height_offset) / .01).astype('<u2')
    height_error = float(np.max(np.abs(packed_heights.astype(np.float64) * .01 + height_offset - heights)))
    assert height_error <= .005001
    size = write_compressed_envelope(OUTPUT / 'terrain.json', packed_heights.tobytes())

    # Join the actual nine-layer source ground-color bake without buildings.
    folder = SOURCE_ROOT / 'material-data/preview-light/ground'
    report = load(folder / 'ground-bake-report.json')
    stitched = Image.new('RGB', (2048, 2048))
    for tile in report['tiles']:
        image = Image.open(folder / tile['png']).convert('RGB')
        gutter, resolution = tile['gutter'], tile['resolution']
        assert resolution == 256
        image = image.crop((gutter, gutter, gutter+resolution, gutter+resolution))
        stitched.paste(image, (tile['x']//252*256, tile['y']//252*256))
    scale = 256/252
    # fractional EXTENT sampling keeps crop registration exact at pixel centers.
    bounds = (425*scale, 381*scale, 1625*scale, 1581*scale)
    color = stitched.transform((1220, 1220), Image.Transform.EXTENT, bounds, resample=Image.Resampling.BILINEAR)
    color.save(OUTPUT / 'terrain-color.webp', quality=88, method=6)
    # Sample the original 1024px source bake, not an upscale of the light bake.
    folder = SOURCE_ROOT / 'material-data/ground'
    report = load(folder / 'ground-bake-report.json')
    stitched = Image.new('RGB', (8192, 8192))
    for tile in report['tiles']:
        image = Image.open(folder / tile['png']).convert('RGB')
        gutter, resolution = tile['gutter'], tile['resolution']
        stitched.paste(image.crop((gutter, gutter, gutter+resolution, gutter+resolution)), (tile['x']//252*1024, tile['y']//252*1024))
    scale = 1024/252
    bounds = (425*scale, 381*scale, 1625*scale, 1581*scale)
    color = stitched.transform((2048, 2048), Image.Transform.EXTENT, bounds, resample=Image.Resampling.BILINEAR)
    color.save(OUTPUT / 'terrain-detail.webp', quality=72, method=6)
    return dict(url='terrain.json', encoding='gzip-base64', componentType='uint16-le', heightOffset=height_offset, heightScale=.01, maxErrorMeters=height_error, width=601, height=601,
                step=2, minX=-600, minZ=-600, rows='north-to-south', minHeight=float(heights.min()),
                maxHeight=float(heights.max()), textureUrl='terrain-color.webp', textureSize=[1220, 1220], detailTextureUrl='terrain-detail.webp', detailTextureSize=[2048, 2048],
                sourceSamplingMeters=1, renderSamplingMeters=2,
                rawBytes=packed_heights.nbytes, **size)


def build_geometry():
    assembly = load(SOURCE / 'assembly-manifest.json')
    library = {m['id']: m for m in load(SOURCE / 'mesh-manifest.json')['meshes']}
    groups = collections.defaultdict(list)
    for item in assembly['instances']:
        if item['render_role'] != 'source_geometry':
            continue
        lo, hi = item['world_bounds']
        if hi[0] < 425 or lo[0] > 1625 or hi[1] < 435 or lo[1] > 1635:
            continue
        groups[item['mesh_id']].append(item)

    atlas = MaterialAtlas(SOURCE_ROOT, OUTPUT, load, MATERIALS)
    atlas_info = atlas.prepare(groups, library)
    binary = bytearray()
    meshes, selected_evidence = [], []
    def append(array, count):
        binary.extend(b'\0' * (-len(binary) % 4))
        record = dict(byteOffset=len(binary), count=count)
        binary.extend(array.tobytes())
        return record

    original_triangles = unique_triangles = instanced_triangles = 0
    maximum_position_error = 0.
    for number, (ident, items) in enumerate(sorted(groups.items()), 1):
        info = library[ident]
        selected = choose_lod(info)
        positions, normals, faces, uv, tiles = read_source_geometry(info, selected, atlas)
        matrices = []
        for item in items:
            matrix = ROTATION @ np.asarray(item['matrix_blender'], dtype=np.float64) @ ROTATION_INVERSE
            matrix[:3, 3] += WORLD_ORIGIN
            # Flatten each matrix in Three.js column-major order.
            matrices.append(matrix.T.astype('<f4').ravel())
        matrices = np.asarray(matrices, dtype='<f4')
        minimum = positions.min(axis=0).astype(np.float64)
        step = np.maximum((positions.max(axis=0).astype(np.float64) - minimum) / 65535., 1e-12)
        quantized = np.clip(np.rint((positions - minimum) / step), 0, 65535).astype('<u2')
        actual_error = np.max(np.abs(quantized.astype(np.float64) * step + minimum - positions), axis=0)
        linear = matrices.reshape(-1, 4, 4).transpose(0, 2, 1)[:, :3, :3]
        world_error = float(np.max(np.linalg.norm(np.abs(linear) @ actual_error, axis=1)))
        use_quantized = world_error <= .02
        position_record = append(quantized if use_quantized else positions, len(positions))
        position_record.update(componentType='uint16' if use_quantized else 'float32')
        if use_quantized:
            position_record.update(min=minimum.tolist(), scale=step.tolist(), maxWorldErrorMeters=world_error)
            maximum_position_error = max(maximum_position_error, world_error)
        indices = append(faces, faces.size)
        indices['componentType'] = 'uint16' if faces.dtype.itemsize == 2 else 'uint32'
        record = dict(id=ident, name=info['asset'].rsplit('/', 1)[-1], material=material_id(info['asset']),
                      positions=position_record, normals=append(normals, len(normals)),
                      indices=indices, instances=append(matrices, len(matrices)),
                      triangles=len(faces), sourceLODVertexCount=selected['vertex_count'])
        uv_min = uv.min(axis=0).astype(np.float64)
        uv_step = np.maximum((uv.max(axis=0).astype(np.float64) - uv_min) / 4095, 1e-12)
        packed_uv = np.clip(np.rint((uv - uv_min) / uv_step), 0, 4095).astype('<u2')
        record['uvs'] = dict(**append(packed_uv, len(uv)), min=uv_min.tolist(), scale=uv_step.tolist())
        record['tiles'] = append(tiles, len(tiles))
        meshes.append(record)
        selected_evidence.append(dict(id=ident, asset=info['asset'], sourceFile=selected['file'],
                                     sourceSha256=selected['sha256'], sourceBufferOffset=selected['buffer_offset'],
                                     sourceVertexCount=selected['vertex_count'], sourceTriangles=selected['triangle_count'],
                                     outputVertices=len(positions), outputTriangles=len(faces), instances=len(items)))
        unique_triangles += len(faces)
        instanced_triangles += len(faces) * len(items)
        original_triangles += info['buffer']['triangle_count'] * len(items)
        if number % 100 == 0:
            print('WEB_MESH', number, '/', len(groups), 'MiB', round(len(binary)/2**20, 2), flush=True)
    size = write_compressed_envelope(OUTPUT / 'geometry.json', binary)
    # A bounded separate payload upgrades up to 24 low-reuse structural models.
    # Base placements remain unchanged and remain immediately usable.
    candidates = []
    for ident, items in groups.items():
        info = library[ident]
        if len(items) > 4 or not any(k in info['asset'].lower() for k in ('building', 'trenches', 'bridge', 'stairs', 'wall')):
            continue
        base = choose_lod(info)
        choices = [lod for lod in info['all_validated_lods'] if base['triangle_count'] < lod['triangle_count'] <= 2400]
        if choices:
            fine = max(choices, key=lambda lod: lod['triangle_count'])
            area = np.prod(np.sort(np.asarray(info['bounds_max_m']) - info['bounds_min_m'])[-2:])
            candidates.append((area, ident, fine))
    base_binary = binary
    binary = bytearray()
    details = []
    for _, ident, fine in sorted(candidates, reverse=True)[:24]:
        positions, normals, faces, uv, tiles = read_source_geometry(library[ident], fine, atlas)
        lo = positions.min(axis=0).astype(np.float64)
        step = np.maximum((positions.max(axis=0).astype(np.float64) - lo) / 65535, 1e-12)
        uv_lo = uv.min(axis=0).astype(np.float64)
        uv_step = np.maximum((uv.max(axis=0).astype(np.float64) - uv_lo) / 4095, 1e-12)
        details.append(dict(id=ident,
            positions=dict(**append(np.rint((positions-lo)/step).astype('<u2'), len(positions)), componentType='uint16', min=lo.tolist(), scale=step.tolist()),
            normals=append(normals, len(normals)), indices=dict(**append(faces, faces.size), componentType='uint16' if faces.dtype.itemsize==2 else 'uint32'),
            uvs=dict(**append(np.rint((uv-uv_lo)/uv_step).astype('<u2'), len(uv)), min=uv_lo.tolist(), scale=uv_step.tolist()), tiles=append(tiles, len(tiles))))
    detail_size = write_compressed_envelope(OUTPUT / 'geometry-detail.json', binary)
    binary = base_binary
    atlas_info.update(verifiedMeshLODs=atlas.verified, fallbackMeshLODs=atlas.fallback, legacyLODMaterialNameAliases=atlas.lod_material_fallbacks)
    write_json(OUTPUT / 'source-lod-evidence.json', selected_evidence)
    return (dict(url='geometry.json', encoding='gzip-base64', byteLength=len(binary),
                 compressedBytes=size['compressedBytes'], transportBytes=size['transportBytes'], meshes=meshes,
                 atlas=atlas_info, detail=dict(url='geometry-detail.json', meshes=details, **detail_size)),
            dict(uniqueMeshes=len(meshes), instances=sum(len(v) for v in groups.values()),
                 originalTrianglesInstanced=original_triangles, trianglesUnique=unique_triangles,
                 trianglesInstanced=instanced_triangles, geometryRawBytes=len(binary),
                 geometryCompressedBytes=size['compressedBytes'], geometryTransportBytes=size['transportBytes'], maxPositionErrorMeters=maximum_position_error,
                 detailModels=len(details), detailTrianglesUnique=sum(d['indices']['count']//3 for d in details),
                 detailMaxAdditionalTriangles=sum((d['indices']['count']//3 - next(m['triangles'] for m in meshes if m['id']==d['id'])) * len(groups[d['id']]) for d in details)))


def validate(manifest):
    geometry = read_compressed_envelope(OUTPUT / manifest['geometry']['url'])
    for mesh in manifest['geometry']['meshes']:
        indices = mesh['indices']
        index_array = np.frombuffer(geometry, '<u2' if indices['componentType']=='uint16' else '<u4', indices['count'], indices['byteOffset'])
        assert index_array.max() < mesh['positions']['count']
        matrices = np.frombuffer(geometry, '<f4', mesh['instances']['count'] * 16, mesh['instances']['byteOffset']).reshape(-1, 4, 4).transpose(0, 2, 1)
        assert np.isfinite(matrices).all() and np.allclose(matrices[:, 3, :], [0, 0, 0, 1])
        assert np.all(np.abs(np.linalg.det(matrices[:, :3, :3])) > 1e-10)
    detail = manifest['geometry']['detail']
    detail_buffer = read_compressed_envelope(OUTPUT / detail['url'])
    for buffer, meshes in [(geometry, manifest['geometry']['meshes']), (detail_buffer, detail['meshes'])]:
        for mesh in meshes:
            idx = mesh['indices']
            faces = np.frombuffer(buffer, '<u2' if idx['componentType']=='uint16' else '<u4', idx['count'], idx['byteOffset']).reshape(-1,3)
            assert faces.max() < mesh['positions']['count']
            tiles = np.frombuffer(buffer, 'u1', mesh['tiles']['count'], mesh['tiles']['byteOffset'])
            assert tiles.max() < 64 and len(tiles) == mesh['positions']['count']
            assert np.all(tiles[faces] == tiles[faces][:,:1]), 'Atlas tile must be constant within each face'
            uv = mesh['uvs']
            assert uv['count'] == len(tiles)
            decoded = np.frombuffer(buffer,'<u2',uv['count']*2,uv['byteOffset']).reshape(-1,2) * uv['scale'] + uv['min']
            assert np.isfinite(decoded).all()
    heights = np.frombuffer(read_compressed_envelope(OUTPUT / manifest['terrain']['url']), '<u2').reshape(601,601).astype(np.float64) * manifest['terrain']['heightScale'] + manifest['terrain']['heightOffset']
    assert np.isfinite(heights).all()
    # Assert independent tactical-map calibration at all four corners + center.
    for x, by in [(425,1635), (1625,1635), (425,435), (1625,435), (1025,1035)]:
        lat, lng = (by-1635)*256/1200, (x-425)*256/1200
        assert abs((lng-128)*4.6875-(x-1025)) < 1e-9
        assert abs((-lat-128)*4.6875-(1035-by)) < 1e-9
    print('WEB_VALIDATE_OK',len(manifest['geometry']['meshes']),'meshes',manifest['stats']['instances'],'instances',flush=True)


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    terrain = build_terrain()
    geometry, stats = build_geometry()
    manifest = dict(version=3, mapId='trench', mapName='堑壕战', sourcePlatform='PC',
                    coordinateSystem='three-y-up-meters', metersPerMapUnit=4.6875,
                    mapBounds=dict(west=0, east=256, north=0, south=-256),
                    sourceWorldBoundsBlenderMeters=dict(min=[425,435], max=[1625,1635]),
                    conversion=dict(x='(lng-128)*4.6875',z='(-lat-128)*4.6875',y='heightMeters',
                                    sourceBlender='(bx-1025,bz,1035-by)'),
                    terrain=terrain, geometry=geometry, materials=MATERIALS, stats=stats,
                    limitations=[
                        '56 opaque source materials use verified slots and UV0; other shaders use reusable categories. Component overrides and complete original shaders are not restored.',
                        'Native lower source LODs preserve actual geometry and transforms but omit fine visual details.',
                        'Terrain holes, dynamic destruction states, complete vegetation, navigation and collision logic are not restored.',
                        'Terrain and geometry are display data; do not infer validated line of sight or passability.',
                        'Meshes intersecting the 1200m map square are retained whole; some extend beyond the square.'
                    ])
    write_json(OUTPUT / 'manifest.json', manifest)
    validate(manifest)
    # Remove only the two legacy files produced by this exact build script,
    # after the replacement envelopes and manifest have passed validation.
    for filename in ('geometry.bin.gz', 'terrain.f32.gz'):
        obsolete = (OUTPUT / filename).resolve()
        assert obsolete.parent == OUTPUT.resolve()
        if obsolete.is_file():
            obsolete.unlink()
    files = {p.name:p.stat().st_size for p in OUTPUT.iterdir() if p.is_file()}
    runtime_names = ('manifest.json', 'geometry.json', 'terrain.json', 'terrain-color.webp', 'terrain-detail.webp', 'material-color.webp', 'material-normal.webp', 'geometry-detail.json')
    runtime_bytes = sum(files[k] for k in runtime_names)
    assert runtime_bytes <= 7.5 * 2**20, f'Scene budget exceeded: {runtime_bytes / 2**20:.2f} MiB'
    write_json(OUTPUT/'build-report.json',dict(files={k:v for k,v in files.items() if k!='build-report.json'}, runtimeBytes=runtime_bytes,
                                            initialRuntimeBytes=runtime_bytes-files['geometry-detail.json']-files['terrain-detail.webp'],
                                            deferredRuntimeBytes=files['geometry-detail.json']+files['terrain-detail.webp'],
                                            originalSourcesUnmodified=True,sourceGameVersion='1.101.37119.18.19',**stats))
    print(json.dumps(dict(files=files,stats=stats),ensure_ascii=False),flush=True)


if __name__ == '__main__':
    main()
