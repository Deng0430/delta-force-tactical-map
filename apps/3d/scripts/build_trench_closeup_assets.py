"""Optional close-range prototype. Leaves the existing base payloads untouched.

Recover shared source LODs/materials for frequently encountered fortifications;
only the browser's nearest visible instances use these meshes. No game code runs.
"""
from pathlib import Path
import collections
import json
import numpy as np
import build_trench_web_assets as base
from trench_web_materials import MaterialAtlas


def main():
    root = base.OUTPUT
    output = root / 'closeup'
    output.mkdir(exist_ok=True)
    manifest = base.load(root / 'manifest.json')
    source = {m['id']: m for m in base.load(base.SOURCE / 'mesh-manifest.json')['meshes']}
    groups = collections.defaultdict(list)
    for item in base.load(base.SOURCE / 'assembly-manifest.json')['instances']:
        lo, hi = item['world_bounds']
        if item['render_role'] == 'source_geometry' and not (hi[0] < 425 or lo[0] > 1625 or hi[1] < 435 or lo[1] > 1635):
            groups[item['mesh_id']].append(item)
    existing_details = {m['id'] for m in manifest['geometry']['detail']['meshes']}
    candidates = []
    for mesh in manifest['geometry']['meshes']:
        ident = mesh['id']
        # These base objects already have independent shared instance buffers.
        # Keep all base placements, batching, coordinates and payloads unchanged.
        if mesh['instances']['count'] < 32 and ident not in existing_details:
            continue
        name = source[ident]['asset'].lower()
        if not any(word in name for word in ('sandbag', 'blastwall', 'trenches', 'building', 'stair', 'brickwall', 'plankwall')):
            continue
        options = [lod for lod in source[ident]['all_validated_lods'] if mesh['triangles'] < lod['triangle_count'] <= 6000]
        if not options:
            continue
        lod = max(options, key=lambda v: v['triangle_count'])
        priority = 4 if any(w in name for w in ('sandbag', 'blastwall', 'trenches')) else 1
        candidates.append((priority * min(mesh['instances']['count'], 200), ident, lod))
    chosen = sorted(candidates, reverse=True)[:32]
    atlas = MaterialAtlas(base.SOURCE_ROOT, output, base.load, base.MATERIALS)
    atlas_info = atlas.prepare({ident: groups[ident] for _, ident, _ in chosen}, source,
                               grid=5, inner=304, resolve_aliases=True)
    atlas_info['colorUrl'] = 'closeup/' + atlas_info['colorUrl']
    atlas_info['normalUrl'] = 'closeup/' + atlas_info['normalUrl']
    binary = bytearray()
    def append(array, count):
        binary.extend(b'\0' * (-len(binary) % 4))
        record = dict(byteOffset=len(binary), count=count)
        binary.extend(array.tobytes())
        return record
    meshes, evidence = [], []
    source_instances = 0
    for _, ident, lod in chosen:
        positions, normals, faces, uv, tiles = base.read_source_geometry(source[ident], lod, atlas)
        lo = positions.min(axis=0).astype(np.float64)
        step = np.maximum((positions.max(axis=0).astype(np.float64) - lo) / 65535, 1e-12)
        uv_lo = uv.min(axis=0).astype(np.float64)
        uv_step = np.maximum((uv.max(axis=0).astype(np.float64) - uv_lo) / 65535, 1e-12)
        assert faces.max() < len(positions) and np.isfinite(positions).all()
        assert np.all(tiles[faces] == tiles[faces][:, :1])
        meshes.append(dict(id=ident, name=source[ident]['asset'].rsplit('/', 1)[-1],
            material=base.material_id(source[ident]['asset']),
            positions=dict(**append(np.rint((positions-lo)/step).astype('<u2'), len(positions)), componentType='uint16', min=lo.tolist(), scale=step.tolist()),
            normals=append(normals, len(normals)),
            indices=dict(**append(faces, faces.size), componentType='uint16' if faces.dtype.itemsize == 2 else 'uint32'),
            uvs=dict(**append(np.rint((uv-uv_lo)/uv_step).astype('<u2'), len(uv)), min=uv_lo.tolist(), scale=uv_step.tolist()),
            tiles=append(tiles, len(tiles))))
        if np.any(tiles >= 8):
            source_instances += len(groups[ident])
        evidence.append(dict(id=ident, asset=source[ident]['asset'], sourceFile=lod['file'], sourceSha256=lod['sha256'],
                             sourceTriangles=lod['triangle_count'], outputTriangles=len(faces), instances=len(groups[ident])))
        print('CLOSEUP', len(meshes), '/', len(chosen), meshes[-1]['name'], len(faces), flush=True)
    size = base.write_compressed_envelope(output / 'geometry.json', binary)
    closeup = dict(version=1, url='closeup/geometry.json', meshes=meshes, atlas=atlas_info,
                   limits=dict(maxInstances=48, maxTriangles=120000, maxDistanceMeters=85),
                   sourceTexturedInstances=source_instances, sourceMaterials=[ref for ref in atlas.tiles], **size)
    base.write_json(output / 'manifest.json', closeup)
    base.write_json(output / 'source-evidence.json', evidence)
    # Validation decodes the actual shipped envelope, never trusted in-memory data.
    decoded = base.read_compressed_envelope(output / 'geometry.json')
    for mesh in meshes:
        idx = mesh['indices']
        faces = np.frombuffer(decoded, '<u2' if idx['componentType']=='uint16' else '<u4', idx['count'], idx['byteOffset'])
        assert faces.max() < mesh['positions']['count']
    manifest['geometry']['closeupUrl'] = 'closeup/manifest.json'
    base.write_json(root / 'manifest.json', manifest)
    report = base.load(root / 'build-report.json')
    old_optional = report.get('closeupRuntimeBytes', 0)
    original_total = report['runtimeBytes'] - old_optional
    original_manifest_bytes = report['files']['manifest.json']
    report['files']['manifest.json'] = (root / 'manifest.json').stat().st_size
    original_total += report['files']['manifest.json'] - original_manifest_bytes
    names = ['manifest.json', 'geometry.json', 'material-color.webp', 'material-normal.webp']
    optional_bytes = sum((output / name).stat().st_size for name in names)
    report.update(runtimeBytes=original_total+optional_bytes,
                  initialRuntimeBytes=original_total-report['files']['geometry-detail.json']-report['files']['terrain-detail.webp'],
                  deferredRuntimeBytes=report['files']['geometry-detail.json']+report['files']['terrain-detail.webp']+optional_bytes,
                  closeupRuntimeBytes=optional_bytes, closeupModels=len(meshes), closeupTexturedInstances=source_instances,
                  closeupAtlasGpuMiB=round(2*atlas_info['size']**2*4*4/3/2**20, 2))
    for name in names:
        report['files']['closeup/'+name] = (output / name).stat().st_size
    for path in root.iterdir():
        if path.is_file() and path.name != 'build-report.json':
            report['files'][path.name] = path.stat().st_size
    report['files']['closeup/source-evidence.json'] = (output / 'source-evidence.json').stat().st_size
    assert report['runtimeBytes'] <= 10 * 2**20, '10 MiB scene resource budget exceeded'
    base.write_json(root / 'build-report.json', report)
    print(json.dumps({k: v for k, v in report.items() if k != 'files'}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
