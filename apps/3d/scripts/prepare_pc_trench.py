"""Decode named PC Retrowar render meshes and source component placements.

The original named Pak paths, hashes and component/native instance references
remain in reports. No lexical name inference or mobile geometry is used.
"""
import argparse
import collections
import hashlib
import json
import struct

import numpy as np

from assemble_cracked_buildings import instance_matrices
from extract_pc_trench import OUT, source_path, write_json
from inspect_cracked_detail import component_matrix
from probe_static_mesh_buffers import SIGNATURE, read_buffer
from read_plain_unreal_packages import read_package


SOURCE = OUT / 'source-data'
C = np.diag([.01, -.01, .01, 1])
CI = np.linalg.inv(C)


def checked_bytes(root, info):
    data = (root / info['file']).read_bytes()
    if hashlib.sha256(data).hexdigest() != info['sha256']:
        raise ValueError('Recovered source hash changed: ' + info['path'])
    return data


def extra_vertex_data(data, buffer):
    pos = buffer['vertex_offset'] + buffer['vertex_count'] * 12
    channels, count, full_uv, high_tangent, _ = struct.unpack_from('<5i', data, pos + 2)
    tangent_size, tangent_count = struct.unpack_from('<2i', data, pos + 22)
    assert count == tangent_count == buffer['vertex_count']
    tangents_offset = pos + 30
    uv_header = tangents_offset + tangent_size * count
    uv_size, uv_count = struct.unpack_from('<2i', data, uv_header)
    expected_size = 8 if full_uv else 4
    assert uv_size == expected_size
    # UE channel-major within each vertex; any trailing padding is not vertices.
    uvs = np.frombuffer(data, dtype='<f4' if full_uv else '<f2', count=count * channels * 2,
                        offset=uv_header + 8).reshape(count, channels, 2)[:, 0].astype(np.float32)
    if not np.isfinite(uvs).all():
        raise ValueError('Nonfinite source UVs')
    # FPackedNormal tangent Z is the second packed vector. The fourth element
    # stores handedness, not a fourth coordinate.
    packed = np.frombuffer(data, dtype='<i2' if high_tangent else 'i1', count=count * 8,
                           offset=tangents_offset).reshape(count, 2, 4)[:, 1, :3]
    normals = np.maximum(packed.astype(np.float32) / (32767 if high_tangent else 127), -1)
    lengths = np.linalg.norm(normals, axis=1)
    valid_normals = bool(np.all(lengths > .8) and np.all(lengths < 1.2))
    if valid_normals:
        normals /= lengths[:, None]
        normals[:, 1] *= -1
    return uvs, normals if valid_normals else np.empty((0, 3), np.float32)


def meshes(refresh_normals=False, refresh_winding=False):
    SOURCE.mkdir(exist_ok=True)
    destination = SOURCE / 'meshes'
    destination.mkdir(exist_ok=True)
    refs = json.loads((OUT / 'mesh-references.json').read_text('utf-8'))
    extraction = json.loads((OUT / 'extraction-manifest.json').read_text('utf-8'))
    results, failures, rejected = [], [], collections.Counter()
    for i, ref in enumerate(refs, 1):
        source = source_path(ref)
        header = extraction.get((source + '.uasset').casefold())
        if not header:
            failures.append(dict(asset=ref, error='Missing named mesh header'))
            continue
        package, _, _ = read_package(checked_bytes(OUT, header))
        if sum(e['class'] == '/Script/Engine.StaticMesh' for e in package['exports']) != 1:
            failures.append(dict(asset=ref, error='Expected one StaticMesh export'))
            continue
        candidates, raw = [], {}
        for suffix in ('.uexp', '.ubulk', '.uptnl'):
            entry = extraction.get((source + suffix).casefold())
            if not entry:
                continue
            data = checked_bytes(OUT, entry)
            raw[entry['file']] = data
            for match in SIGNATURE.finditer(data):
                try:
                    info = read_buffer(data, match.start(), allow_extended_layout=True)
                    candidates.append(dict(info, file=entry['file'], path=entry['path'], sha256=entry['sha256']))
                except (ValueError, struct.error) as error:
                    rejected[str(error)] += 1
        if not candidates:
            failures.append(dict(asset=ref, error='No validated render buffer',
                                 source_files=list(raw), classes=[e['class'] for e in package['exports']]))
            continue
        best = max(candidates, key=lambda b: (b['vertex_count'], b['triangle_count']))
        data = raw[best['file']]
        vertices = np.frombuffer(data, '<f4', best['vertex_count'] * 3, best['vertex_offset']).reshape(-1, 3).copy()
        vertices *= np.array([.01, -.01, .01], np.float32)
        indices = np.frombuffer(data, '<u4' if best['index_stride'] == 4 else '<u2',
                                best['triangle_count'] * 3, best['index_offset']).reshape(-1, 3)
        # UE source faces are clockwise in its handedness. Reflecting Y into
        # Blender already converts them to outward CCW: do NOT reverse again.
        # Cross-checked against the independent serialized TangentZ normals in
        # all 3,691 named source meshes (all have outward majority agreement).
        faces = indices.astype(np.int32)
        uvs, normals = extra_vertex_data(data, best)
        identity = hashlib.sha256(ref.casefold().encode()).hexdigest()[:20]
        geometry = destination / (identity + '.npz')
        if geometry.exists():
            with np.load(geometry, allow_pickle=False) as old:
                if not all(np.array_equal(old[k], v) for k, v in dict(vertices=vertices, uvs=uvs).items()):
                    raise ValueError('Existing decoded geometry differs: ' + ref)
                if not np.array_equal(old['faces'],faces) and not (refresh_winding and np.array_equal(old['faces'],faces[:,[0,2,1]])):
                    raise ValueError('Decoded topology differs; only explicit reversal of generated winding is allowed')
                if not refresh_normals and not np.array_equal(old['normals'],normals):
                    raise ValueError('Decoded normals differ; explicit --refresh-normals required')
            if refresh_normals or refresh_winding:
                np.savez_compressed(geometry, vertices=vertices, faces=faces, uvs=uvs, normals=normals)
        else:
            np.savez_compressed(geometry, vertices=vertices, faces=faces, uvs=uvs, normals=normals)
        results.append(dict(id=identity, asset=ref, geometry=geometry.relative_to(SOURCE).as_posix(),
                            bounds_min_m=vertices.min(axis=0).astype(float).tolist(),
                            bounds_max_m=vertices.max(axis=0).astype(float).tolist(),
                            lod_selection='Largest validated source render vertex buffer; no synthetic subdivision',
                            header=header['file'], buffer=best, all_validated_lods=candidates,
                            normals_decoded=bool(len(normals)), name_from_verified_pak_index=True))
        if i % 200 == 0:
            print('MESH_DECODE', i, '/', len(refs), 'failed', len(failures), flush=True)
    report = dict(source_platform='PC', meshes=results, failures=failures, rejected_buffer_candidates=dict(rejected),
                  requested_meshes=len(refs), decoded_meshes=len(results),
                  vertices=sum(m['buffer']['vertex_count'] for m in results),
                  triangles=sum(m['buffer']['triangle_count'] for m in results))
    write_json(SOURCE / 'mesh-manifest.json', report)
    print('MESH_DECODE_DONE', json.dumps({k: v for k, v in report.items() if k not in ('meshes', 'failures')}, ensure_ascii=False), flush=True)
    if failures:
        print('MESH_FAILURES', json.dumps(failures[:20], ensure_ascii=False), flush=True)


def pc_instance_matrices(package, export, data):
    start = export['native_offset']
    end = export['serial_offset'] - package['header_size'] + export['serial_size']
    # Retrowar contains 21 deliberately empty rock ISM components. This fixed
    # native representation has a 64-byte element stride and count zero, not an
    # unreadable/nonempty matrix array. Never create a mesh at their origin.
    if (export['class'] == '/Script/Engine.InstancedStaticMeshComponent'
            and end-start == 36 and struct.unpack_from('<9i', data, start) == (0,0,1,64,0,4,0,0,0)):
        return np.empty((0,4,4)), dict(native_matrix_array_offset=start+12, instance_count=0,
                                     stride=64, explicit_empty_native_instance_array=True)
    return instance_matrices(package, export, data)


def placements():
    packages = json.loads((OUT / 'scene-packages.json').read_text('utf-8'))['packages']
    library = json.loads((SOURCE / 'mesh-manifest.json').read_text('utf-8'))
    by_path = {m['asset']: m for m in library['meshes']}
    extraction = json.loads((OUT / 'extraction-manifest.json').read_text('utf-8'))
    instances, skipped, failures, native, seen = [], collections.Counter(), [], [], set()
    for package in packages:
        path = package['asset_path']
        package_id = hashlib.sha256(path.casefold().encode()).hexdigest()[:16]
        entry = next(e for e in extraction.values() if e['file'] == package['export_file'])
        data = checked_bytes(OUT, entry)
        for index, export in enumerate(package['exports'], 1):
            props = {p['name']: p.get('value') for p in export.get('properties', [])}
            ref = props.get('StaticMesh', '').split('.')[0]
            if not ref.startswith('/Game/'):
                continue
            if ref not in by_path:
                failures.append(dict(package=path, component=index, asset=ref, error='Mesh unavailable'))
                continue
            if props.get('bHiddenInGame') or props.get('bVisible') is False:
                skipped['source_hidden_component'] += 1
                continue
            outer = export['outer']
            if outer > 0:
                outer_props = {p['name']: p.get('value') for p in package['exports'][outer - 1].get('properties', [])}
                if outer_props.get('bHidden'):
                    skipped['source_hidden_actor'] += 1
                    continue
            try:
                component = component_matrix(package, index)
                if 'Instanced' in export['class']:
                    local, check = pc_instance_matrices(package, export, data)
                    native.append(dict(package=path, component=index, **check))
                else:
                    local = [np.eye(4)]
            except ValueError as error:
                failures.append(dict(package=path, component=index, asset=ref, error=str(error)))
                continue
            mesh = by_path[ref]
            lo, hi = np.asarray(mesh['bounds_min_m']), np.asarray(mesh['bounds_max_m'])
            corners = np.array([[x, y, z] for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])])
            for instance_index, local_matrix in enumerate(local):
                matrix = C @ component @ local_matrix @ CI
                if not np.isfinite(matrix).all() or abs(np.linalg.det(matrix[:3, :3])) < 1e-10:
                    failures.append(dict(package=path, component=index, instance=instance_index, error='Singular/nonfinite source transform'))
                    continue
                key = (mesh['id'], tuple(np.round(matrix.ravel(), 5)))
                if key in seen:
                    skipped['same_asset_same_transform'] += 1
                    continue
                seen.add(key)
                world = corners @ matrix[:3, :3].T + matrix[:3, 3]
                group = path.split('/Runtime/', 1)[1].split('/', 1)[0]
                role = ('material_decal_reference' if 'decal' in ref.lower() else
                        'far_lod_reference' if '/Landmark/MergedAssets/' in ref else 'source_geometry')
                instances.append(dict(id=f'{package_id}_C{index}_I{instance_index}', asset=ref, mesh_id=mesh['id'],
                                      package=path, component=index, component_name=export['name'],
                                      instance=instance_index, is_native_instance='Instanced' in export['class'],
                                      matrix_blender=matrix.tolist(), world_bounds=[world.min(axis=0).tolist(), world.max(axis=0).tolist()],
                                      scene_group=group, render_role=role))
    report = dict(source_platform='PC', instances=instances, failures=failures, skipped=dict(skipped),
                  native_instance_checks=native, groups=dict(collections.Counter(i['scene_group'] for i in instances)),
                  unique_meshes=len({i['mesh_id'] for i in instances}), complete_game_level=False,
                  placement_source='Named PC scene components and native instance matrices; UE cm to Blender metres')
    write_json(SOURCE / 'assembly-manifest.json', report)
    print('PLACEMENTS_DONE', json.dumps({k: v for k, v in report.items() if k not in ('instances', 'failures', 'native_instance_checks')}, ensure_ascii=False),
          'instances', len(instances), 'failures', len(failures), flush=True)
    if failures:
        print('PLACEMENT_FAILURES', json.dumps(failures[:20], ensure_ascii=False), flush=True)


def terrain():
    from recover_map_terrain import recover
    report = recover(OUT, preserve_bound_disagreements=True, named_pc=True)
    disagreements = report['nonhole_stored_bound_disagreements']
    if any(item['lod']==0 for item in disagreements):
        raise ValueError('Fine terrain bounds disagree; requires explicit investigation')
    print('PC_TERRAIN_DONE',report['grid_shape'],'seam_error_m',report['max_shared_edge_height_difference_m'],
          'coarse_bound_warnings',len(disagreements),'holes_restored',report['terrain_holes_restored'],flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage', choices=('meshes', 'placements', 'terrain', 'all'), default='all')
    parser.add_argument('--refresh-normals', action='store_true', help='Recompute only generated normal attributes; refuse changed geometry/UVs')
    parser.add_argument('--refresh-winding', action='store_true', help='Correct only generated face orientation; reject other topology changes')
    args = parser.parse_args()
    if args.stage in ('meshes', 'all'):
        meshes(args.refresh_normals,args.refresh_winding)
    if args.stage in ('placements', 'all'):
        placements()
    if args.stage in ('terrain', 'all'):
        terrain()
