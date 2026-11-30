"""Read named local vehicle packages into a new isolated web-source directory.

Source Paks and all previous recoveries remain unchanged. No game code runs.
"""
import json
import hashlib
from pathlib import Path
import numpy as np
import extract_pc_trench as extraction
import extract_pc_vehicle_targets as targets
from prepare_pc_trench import extra_vertex_data
from probe_static_mesh_buffers import SIGNATURE, read_buffer
from pc_skeletal_reference_mesh import candidates as skeletal_candidates
from prepare_pc_vehicle_assembly import local, native_transform, C, CI

ROOT = Path(__file__).resolve().parents[1] / 'resources/pc-1.101.37119.18/vehicle-web-sources'
BLUEPRINTS = {
    'gtq35': 'GTQ-35/BP_GTQ35_HD', 'lav-aa': 'LAVAD/Appearance_Base/BP_LAVAD_HD',
    'fsv': 'WheeledTank/Appearance_Base/BP_WheeledTank_HD', 'atv': 'ATV/Appearance_Base/BP_ATV',
    'orv': 'ORV/Appearance_Base/BP_ORV_HD', 'lsov': 'LSOV/Appearance_Base/BP_LSOV_HD',
    'aav': 'AAV7/BP_AAV7_HD', 'ah64': 'AH64/BP_AH64_HD', 'motorboat': 'MotorBoat/BP_MotorBoat_HD',
}
WHOLE_MESHES = {
    'littlebird': '/Game/Models/Vehicles/LittleBird/Appearance_Base/LittleBird_3P',
    'transport': '/Game/Models/Vehicles/Heli_Blackhawk2035/Appearance_Base/carrier_heli_Blackhawk_3P_LOD3',
    'f35': '/Game/Models/Vehicles/F35/Appearance_Base/F35_body_3P_LOD3',
    'attackboat': '/Game/Models/Vehicles/AgainstBoat/Appearance_Base/AgainstBoat_3P_LOD4',
    'assaultboat': '/Game/Environment/Props/Transport/Vehicle/SM_M_Transport_Vehicle_SpeedBoat_02A',
}


def main():
    ROOT.mkdir(parents=True, exist_ok=True)
    extraction.OUT = ROOT; targets.ROOT = ROOT
    assets = extraction.Assets()
    refs = ['/Game/BluePrints/Vehicles/' + value for value in BLUEPRINTS.values()] + list(WHOLE_MESHES.values())
    assets.extract_entries(assets.package_files(refs), '3D map deployed vehicle source packages')
    packages = []
    for ref in refs:
        header = assets.manifest.get((extraction.source_path(ref) + '.uasset').casefold())
        if header:
            packages.append(targets.decode(header, assets.manifest))
    dependencies = {item['path'].split('.')[0] for package in packages for item in package['imports']
                    if item['class'] in ('StaticMesh', 'SkeletalMesh') and item['path'].startswith('/Game/Models/Vehicles/')}
    assets.extract_entries(assets.package_files(dependencies), 'Serialized vehicle display components')
    models = {}
    refs = sorted(dependencies | set(WHOLE_MESHES.values()))
    folder = ROOT / 'meshes'; folder.mkdir(exist_ok=True)
    for ref in refs:
        source = extraction.source_path(ref)
        header = assets.manifest.get((source + '.uasset').casefold())
        if not header:
            continue
        package = targets.decode(header, assets.manifest)
        is_skeletal = any(e['class'] == '/Script/Engine.SkeletalMesh' for e in package['exports'])
        choices = []
        for suffix in ('.uexp', '.ubulk', '.uptnl'):
            entry = assets.manifest.get((source + suffix).casefold())
            if not entry:
                continue
            data = (ROOT / entry['file']).read_bytes()
            assert hashlib.sha256(data).hexdigest() == entry['sha256']
            if is_skeletal:
                for info, vertices, faces, uv, normals in skeletal_candidates(data):
                    choices.append((info, vertices, faces, normals, entry))
            else:
                for match in SIGNATURE.finditer(data):
                    try:
                        info = read_buffer(data, match.start(), allow_extended_layout=True)
                        vertices = np.frombuffer(data, '<f4', info['vertex_count'] * 3, info['vertex_offset']).reshape(-1, 3).copy() * [.01, -.01, .01]
                        faces = np.frombuffer(data, '<u4' if info['index_stride'] == 4 else '<u2', info['triangle_count'] * 3, info['index_offset']).reshape(-1, 3).copy()
                        _, normals = extra_vertex_data(data, info)
                        choices.append((info, vertices, faces, normals, entry))
                    except (ValueError, IndexError):
                        continue
        if not choices:
            print('NO_VALID_GEOMETRY', ref, flush=True); continue
        under = [row for row in choices if 60 <= row[0]['triangle_count'] <= 1800]
        selected = max(under, key=lambda row: row[0]['triangle_count']) if under else min(choices, key=lambda row: row[0]['triangle_count'])
        info, vertices, faces, normals, entry = selected
        ident = hashlib.sha256(ref.encode()).hexdigest()[:20]
        np.savez_compressed(folder / (ident + '.npz'), vertices=vertices, faces=faces, normals=normals)
        models[ref] = dict(id=ident, file='meshes/' + ident + '.npz', sourceFile=entry['file'], sourceSha256=entry['sha256'], nativeLOD=info)
    vehicles = {}
    for key, suffix in BLUEPRINTS.items():
        package = next((p for p in packages if p['asset'].endswith('/' + suffix + '.uasset')), None)
        if not package:
            continue
        objects = {e['object_path']: e for e in package['exports']}
        by_name = {e['name']: e for e in package['exports']}
        parents = {}
        for node in package['exports']:
            if node['class'] != '/Script/Engine.SCS_Node':
                continue
            v = node['values']; template = v.get('ComponentTemplate')
            if not template:
                continue
            parent_name = v.get('ParentComponentOrVariableName')
            if parent_name in by_name:
                parents[template] = by_name[parent_name]['object_path']
            for child in v.get('ChildNodes', []):
                child_template = objects[child]['values'].get('ComponentTemplate')
                if child_template:
                    parents[child_template] = template
        for obj in objects.values():
            parent = obj['values'].get('AttachParent')
            if parent in objects:
                parents[obj['object_path']] = parent
        def world(path, chain=()):
            if path in chain:
                raise ValueError('Cyclic vehicle hierarchy')
            matrix = local(objects[path]['values']); parent = parents.get(path)
            return world(parent, (*chain, path)) @ matrix if parent else matrix
        parts = []
        for obj in objects.values():
            v = obj['values']; ref = v.get('StaticMesh') or v.get('SkeletalMesh')
            if not isinstance(ref, str) or ref.split('.')[0] not in models:
                continue
            if v.get('bHiddenInGame') or v.get('bVisible') is False or v.get('bOnlyOwnerSee'):
                continue
            if any(word in obj['name'].lower() for word in ('carrier_weapon', 'collision', 'colmesh', 'scanning')):
                continue
            matrix = world(obj['object_path'])
            transforms = v.get('InitWheelTransforms')
            matrices = [matrix @ native_transform(t) for t in transforms] if isinstance(transforms, list) else [matrix]
            for transform in matrices:
                parts.append(dict(asset=ref.split('.')[0], matrix_blender=(C @ transform @ CI).tolist(), component=obj['name']))
        vehicles[key] = dict(parts=parts, sourceBlueprint=package['asset'])
    for key, ref in WHOLE_MESHES.items():
        if ref in models:
            vehicles[key] = dict(parts=[dict(asset=ref, matrix_blender=np.eye(4).tolist())], sourceBlueprint=None, wholeSourceLOD=True)
    extraction.write_json(ROOT / 'web-source-manifest.json', dict(vehicles=vehicles, meshes=models, sourcePlatform='PC', sourcePackagesUnmodified=True))
    print('WEB_VEHICLE_SOURCES', [(key, len(v['parts'])) for key, v in vehicles.items()], flush=True)


if __name__ == '__main__':
    main()
