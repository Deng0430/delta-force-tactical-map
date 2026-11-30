"""Prepare the eight readable near-rock meshes and original placements.

Only already-extracted plaintext source records are read. Names are inherited
from the existing bounded lexical associations, not a decrypted asset index.
"""
import collections
import hashlib
import json
from pathlib import Path

import numpy as np

from assemble_cracked_buildings import C, CI, component_matrix, instance_matrices, runtime_path
from recover_cracked_body_materials import vertex_attributes


BASE = Path(__file__).resolve().parents[1]
RAW = BASE / 'resources/backup-20261109111225/plain-chunk82'
WHITE = BASE / 'resources/exports-cracked-detailed-v2'
OUT = BASE / 'resources/exports-cracked-source-materials/rocks'


def main():
    OUT.mkdir(exist_ok=True)
    packages = {p['record']: p for p in json.loads((RAW / 'package-metadata.json').read_text())['packages']}
    original = json.loads((WHITE / 'assembly-manifest.json').read_text())
    audit = json.loads((WHITE / 'remaining-resource-audit.json').read_text())
    meshes = {m['id']: m for m in json.loads((WHITE / 'mesh-manifest.json').read_text())['meshes']}
    rows = audit['references']['fine_rocks_not_imported']
    definitions = {}
    for row in rows:
        asset = row['asset']
        if asset in definitions:
            continue
        association = original['associations'][asset]
        assert association['category'] == 'nature_kept_as_hlod'
        info = meshes[association['mesh_id']]
        path = RAW / info['source']
        data = path.read_bytes()
        uv, colours, stream = vertex_attributes(data, info)
        assert np.isfinite(uv[:, 0]).all()
        uv_path = OUT / f"{info['id']}-uv0.npz"
        np.savez_compressed(uv_path, uv0=uv[:, 0],
                            colours=colours if colours is not None else np.empty((0, 4), np.uint8))
        geometry = np.load(WHITE / info['geometry'])
        assert geometry['vertices'].shape == (info['vertex_count'], 3)
        assert geometry['faces'].shape == (info['triangle_count'], 3)
        definitions[asset] = dict(asset=asset, **association, mesh=info,
                                  uv_file=uv_path.name, source_sha256=hashlib.sha256(data).hexdigest(),
                                  source_uv_sha256=hashlib.sha256(uv[:, 0].tobytes()).hexdigest(),
                                  source_stream=stream)
    assert len(definitions) == 8
    instances = []
    checks = []
    seen = set()
    skipped = []
    cached = {}
    for row in rows:
        package = packages[row['package_record']]
        index = row['component_export_index']
        export = package['exports'][index - 1]
        props = {p['name']: p.get('value') for p in export['properties']}
        parent = package['exports'][export['outer'] - 1] if export['outer'] > 0 else None
        parent_props = {p['name']: p.get('value') for p in parent.get('properties', [])} if parent else {}
        assert props['StaticMesh'].split('.')[0] == row['asset']
        if props.get('bHiddenInGame') or parent_props.get('bHidden'):
            skipped.append(dict(package=package['record'], component=index, reason='source_hidden'))
            continue
        level = runtime_path(package)
        assert level and level.startswith(('/Game/Maps/BuildMaps/Cracked/Runtime/',
                                           '/Game/Maps/BuildMaps/Cracked_Warehouse/Runtime/'))
        component = component_matrix(package, index)
        native = 'Instanced' in export['class']
        if native:
            if package['record'] not in cached:
                cached[package['record']] = (RAW / package['export_source']).read_bytes()
            local, check = instance_matrices(package, export, cached[package['record']])
            checks.append(dict(package=package['record'], component=index, **check))
        else:
            local = [np.eye(4)]
        definition = definitions[row['asset']]
        info = definition['mesh']
        lo, hi = np.array(info['bounds_min_m']), np.array(info['bounds_max_m'])
        corners = np.array([[x, y, z] for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])])
        for ordinal, matrix in enumerate(local):
            transform = C @ component @ matrix @ CI
            key = (info['id'], tuple(np.round(transform.ravel(), 4)))
            if key in seen:
                skipped.append(dict(package=package['record'], component=index, instance=ordinal,
                                    reason='same_mesh_same_transform'))
                continue
            seen.add(key)
            world = corners @ transform[:3, :3].T + transform[:3, 3]
            assert np.isfinite(transform).all() and np.max(np.abs(world)) < 5000
            assert np.linalg.det(transform[:3, :3]) > 0
            instances.append(dict(id=f"RP{package['record']}_C{index}_I{ordinal}", asset=row['asset'],
                                  mesh_id=info['id'], matrix_blender=transform.tolist(),
                                  package_record=package['record'], component_export_index=index,
                                  instance_index=ordinal, is_native_instance=native, level=level,
                                  world_bounds=[world.min(axis=0).tolist(), world.max(axis=0).tolist()]))
    assert len(instances) == 503 and not skipped
    result = dict(definitions=definitions, instances=instances, native_array_checks=checks,
                  source_components=len(rows), instance_counts=dict(collections.Counter(r['mesh_id'] for r in instances)),
                  skipped=skipped, source_asset_names_decrypted=False,
                  geometric_surface_agreement_pending=True,
                  shading='Source topology with calculated smooth vertex normals; packed game tangent normals not decoded',
                  rock_materials_restored=False)
    (OUT / 'rock-assembly-manifest.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(dict(meshes=len(definitions), instances=len(instances), components=len(rows),
                          native_arrays=len(checks), counts=result['instance_counts'], skipped=skipped), indent=2))


if __name__ == '__main__':
    main()
