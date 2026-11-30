"""Recover omitted PC Retrowar village buildings, including blueprint mesh defaults.

Read verified installed Pak entries with the existing offline decoder. The separate
3D project is read only; supplementary geometry and provenance live in source/.
"""
from pathlib import Path as _WorkspacePath
import sys as _workspace_sys
_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))
from workspace_paths import APP_2D, APP_3D, CURATED, resource_path
import copy
import hashlib
import json
from pathlib import Path
import struct
import sys

sys.dont_write_bytecode = True
sys.stdout.reconfigure(encoding='utf-8')
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
TOOLS = Path(str(APP_3D / 'scripts'))
BASE = TOOLS.parent/'resources/pc-1.101.37119.18/maps/trench/source-data'
OUTPUT = ROOT/'source/PC提取资源/堑壕战/建筑高度补充'
RAW = OUTPUT/'原始资源'
DATA = OUTPUT/'source-data'
sys.path.insert(0, str(TOOLS))
import extract_pc_trench as extraction
from inspect_cracked_detail import component_matrix
from read_plain_unreal_packages import read_package
from probe_static_mesh_buffers import SIGNATURE, read_buffer


def props(export):
    return {tag['name']: tag.get('value') for tag in export.get('properties', [])}


def primary_mesh(package, index, export):
    if export['class'] not in ('/Script/DFMGameplay.DFMDesStaticMeshComponent','/Script/Engine.StaticMeshComponent'):
        return False
    actor = package['exports'][export['outer']-1]
    if not actor['class'].startswith('/Game/BluePrints/Destructible/'):
        return False
    return any(tag['name'] in ('RootComponent', 'StaticMeshComponent', 'BatchSMC')
               and tag.get('reference_index') == index for tag in actor.get('properties', []))


def decode_destructible(reference, assets, preparation):
    """DestructibleStaticMesh inherits the same validated static render buffers."""
    source = extraction.source_path(reference)
    header = assets.manifest[(source+'.uasset').casefold()]
    package, _, _ = read_package(preparation.checked_bytes(RAW, header))
    if sum(e['class']=='/Script/Engine.DestructibleStaticMesh' for e in package['exports']) != 1:
        raise ValueError('Expected one source DestructibleStaticMesh export')
    candidates, raw = [], {}
    for suffix in ('.uexp', '.ubulk', '.uptnl'):
        entry = assets.manifest.get((source+suffix).casefold())
        if entry is None:
            continue
        data = preparation.checked_bytes(RAW, entry)
        raw[entry['file']] = data
        for match in SIGNATURE.finditer(data):
            try:
                buffer = read_buffer(data, match.start(), allow_extended_layout=True)
                candidates.append(dict(buffer, file=entry['file'], path=entry['path'], sha256=entry['sha256']))
            except (ValueError, struct.error):
                continue
    if not candidates:
        raise ValueError('Missing validated destructible building render buffer')
    best = max(candidates, key=lambda buffer: (buffer['vertex_count'], buffer['triangle_count']))
    data = raw[best['file']]
    vertices = np.frombuffer(data, '<f4', best['vertex_count']*3, best['vertex_offset']).reshape(-1,3).copy()
    vertices *= np.asarray([.01,-.01,.01], np.float32)
    faces = np.frombuffer(data, '<u4' if best['index_stride']==4 else '<u2',
                          best['triangle_count']*3, best['index_offset']).reshape(-1,3).astype(np.int32)
    uvs, normals = preparation.extra_vertex_data(data, best)
    # Independently verify source winding against the serialized vertex normals.
    cross = np.cross(vertices[faces[:,1]]-vertices[faces[:,0]], vertices[faces[:,2]]-vertices[faces[:,0]])
    normal = normals[faces].mean(axis=1)
    valid = np.linalg.norm(cross, axis=1) > 1e-8
    agreement = float(np.mean(np.einsum('ij,ij->i', cross[valid], normal[valid]) > 0))
    if agreement < .95:
        raise ValueError('Source winding disagrees with independent vertex normals')
    identity = hashlib.sha256(reference.casefold().encode()).hexdigest()[:20]
    destination = DATA/'meshes'/f'{identity}.npz'
    attributes = dict(vertices=vertices, faces=faces, uvs=uvs, normals=normals)
    if destination.exists():
        with np.load(destination, allow_pickle=False) as previous:
            if not all(np.array_equal(previous[key], value) for key,value in attributes.items()):
                raise ValueError('Refusing to replace changed recovered building geometry')
    else:
        np.savez_compressed(destination, **attributes)
    return dict(id=identity, asset=reference, geometry=destination.relative_to(DATA).as_posix(),
                bounds_min_m=vertices.min(axis=0).astype(float).tolist(),
                bounds_max_m=vertices.max(axis=0).astype(float).tolist(), header=header['file'],
                buffer=best, all_validated_lods=candidates, normals_decoded=bool(len(normals)),
                winding_normal_agreement=agreement, name_from_verified_pak_index=True,
                source_class='/Script/Engine.DestructibleStaticMesh',
                lod_selection='Largest validated source render buffer; no synthetic geometry')


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    extraction.OUT = RAW
    assets = extraction.Assets()
    prefix = '../../../DeltaForce/Content/Maps/Retrowar/'
    assets.lookup(prefix=prefix)
    selected = sorted(entry['path'] for entry in assets.entries.values()
                      if entry['path'].endswith('.umap') and (
                          '/InterActors/InterActor_' in entry['path'] or '/InterActors_HD/InterActor_' in entry['path']
                          or '/InterActors/ConBreakable/' in entry['path']
                          or '/Distant/' in entry['path'] or '/LA_Defaults_HD/' in entry['path']
                          or ('/LA_Meshs_HD/' in entry['path'] and '_SQ_' not in entry['path'])))
    bases = ['/Game/'+path[len('../../../DeltaForce/Content/'):].rsplit('.',1)[0] for path in selected]
    wanted = [extraction.source_path(base)+suffix for base in bases for suffix in ('.umap', '.uexp')]
    assets.extract_entries([assets.entries[path.casefold()] for path in wanted], 'PC village scene layers')

    def decode(base, suffix):
        path = extraction.source_path(base)
        header = RAW/assets.manifest[(path+suffix).casefold()]['file']
        payload = RAW/assets.manifest[(path+'.uexp').casefold()]['file']
        package = extraction.decode_scene(header, payload, path+suffix)
        if package['property_failures']:
            raise ValueError('Incomplete source property decoding: '+path)
        _, _, resolve = read_package(header.read_bytes())
        return package, resolve

    scenes = [decode(base, '.umap') for base in bases]
    blueprints = sorted({resolve(export['template']).split('.',1)[0]
                         for package, resolve in scenes for index, export in enumerate(package['exports'],1)
                         if primary_mesh(package,index,export) and export['template'] < 0
                         and resolve(export['template']).startswith('/Game/')})
    assets.extract_entries(assets.package_files(blueprints), 'PC village blueprint defaults')
    templates = {}
    blueprint_packages = []
    for reference in blueprints:
        package, resolve = decode(reference, '.uasset')
        blueprint_packages.append(package)
        for index, export in enumerate(package['exports'], 1):
            if export['class'] in ('/Script/DFMGameplay.DFMDesStaticMeshComponent','/Script/Engine.StaticMeshComponent'):
                # Match the exact archetype path imported by the placed component.
                templates[reference+'.'+resolve(index)] = (package, index)

    resolved = []
    evidence = []
    skipped_components = []
    for package, resolve in scenes:
        package = copy.deepcopy(package)
        for index, export in enumerate(package['exports'], 1):
            if not primary_mesh(package,index,export):
                # Individual broken sections and edge states are controlled at
                # runtime; only the actor's initial main/batch mesh is sampled.
                if export['class']=='/Script/DFMGameplay.DFMDesStaticMeshComponent':
                    export['properties'] = [tag for tag in export['properties'] if tag['name']!='StaticMesh']
                    skipped_components.append(dict(package=package['asset_path'],component=index,reason='nonprimary_damage_state'))
                continue
            if export['template'] >= 0:
                raise ValueError('Expected an imported building component archetype')
            reference = resolve(export['template'])
            template_package, template_index = templates[reference]
            template = template_package['exports'][template_index-1]
            defaults = props(template)
            actor = package['exports'][export['outer']-1]
            if defaults.get('bHiddenInGame') or defaults.get('bVisible') is False or props(actor).get('bHidden'):
                export['properties'] = [tag for tag in export['properties'] if tag['name']!='StaticMesh']
                skipped_components.append(dict(package=package['asset_path'],component=index,reason='hidden_primary_template'))
                continue
            if 'StaticMesh' not in defaults and 'StaticMesh' not in props(export):
                skipped_components.append(dict(package=package['asset_path'],component=index,archetype=reference,
                                               reason='runtime_main_mesh_not_serialized'))
                continue
            for name in ('RelativeLocation','RelativeRotation','RelativeScale3D'):
                if name in defaults and name not in props(export):
                    export['properties'].append(copy.deepcopy(next(tag for tag in template['properties'] if tag['name']==name)))
            default_parent = next((tag for tag in template['properties'] if tag['name']=='AttachParent'), None)
            if default_parent and default_parent.get('reference_index',0) and 'AttachParent' not in props(export):
                parent_name = template_package['exports'][default_parent['reference_index']-1]['name']
                parents = [j for j,other in enumerate(package['exports'],1)
                           if other['outer']==export['outer'] and other['name']==parent_name]
                if len(parents)!=1:
                    raise ValueError('Unresolved inherited scene component parent: '+reference)
                export['properties'].append(dict(name='AttachParent',type='ObjectProperty',reference_index=parents[0]))
            if 'StaticMesh' not in props(export):
                tag = next(t for t in template['properties'] if t['name']=='StaticMesh')
                export['properties'].append(copy.deepcopy(tag))
                evidence.append(dict(package=package['asset_path'], component=index, actor=actor['name'],
                                     archetype=reference, blueprint=template_package['asset_path'],
                                     blueprint_component=template_index, static_mesh=defaults['StaticMesh'],
                                     default_transform_blender=component_matrix(template_package, template_index).tolist()))
        resolved.append(package)
    buildings = [item for item in evidence if '/BP_D_SM_M_Building_Village_' in item['archetype']]
    if len(buildings) != 10:
        raise ValueError('Expected ten placed village buildings with inherited mesh references')
    references = {tag['value'].split('.', 1)[0]: 1 for package in resolved for export in package['exports']
                  for tag in export.get('properties', []) if tag['name']=='StaticMesh' and tag.get('value', '').startswith('/Game/')}
    assets.extract_entries(assets.package_files(references), 'PC supplemental source meshes')
    extraction.write_json(RAW/'scene-packages.json', {'packages': [p for p, _ in scenes]})
    extraction.write_json(RAW/'building-blueprints.json', {'packages': blueprint_packages})
    extraction.write_json(OUTPUT/'blueprint-mesh-inheritance.json', evidence)
    extraction.write_json(OUTPUT/'excluded-damage-components.json', skipped_components)

    import prepare_pc_trench as preparation
    preparation.OUT, preparation.SOURCE = RAW, DATA
    DATA.mkdir(exist_ok=True)
    building_refs = set()
    for reference in references:
        header = assets.manifest[(extraction.source_path(reference)+'.uasset').casefold()]
        package, _, _ = read_package(preparation.checked_bytes(RAW, header))
        if any(e['class']=='/Script/Engine.DestructibleStaticMesh' for e in package['exports']):
            building_refs.add(reference)
    extraction.write_json(RAW/'mesh-references.json', {ref:1 for ref in references if ref not in building_refs})
    preparation.meshes()
    library = json.loads((DATA/'mesh-manifest.json').read_text('utf-8'))
    if library['failures']:
        raise ValueError('Incomplete supplemental render buffers')
    library['meshes'].extend(decode_destructible(reference, assets, preparation) for reference in sorted(building_refs))
    library.update(requested_meshes=len(references), decoded_meshes=len(library['meshes']),
                   vertices=sum(m['buffer']['vertex_count'] for m in library['meshes']),
                   triangles=sum(m['buffer']['triangle_count'] for m in library['meshes']))
    extraction.write_json(DATA/'mesh-manifest.json', library)
    extraction.write_json(RAW/'mesh-references.json', references)
    by_path = {mesh['asset']: mesh for mesh in library['meshes']}
    baseline = json.loads((BASE/'assembly-manifest.json').read_text('utf-8'))
    seen = {(item['mesh_id'], tuple(np.round(np.asarray(item['matrix_blender']).ravel(), 5)))
            for item in baseline['instances']}
    convert = np.diag([.01, -.01, .01, 1])
    instances = []
    duplicates = 0
    inherited = {(item['package'],item['component']) for item in evidence}
    for package in resolved:
        package_id = hashlib.sha256(package['asset_path'].casefold().encode()).hexdigest()[:16]
        body_entry = next(item for item in assets.manifest.values() if item['file']==package['export_file'])
        body = preparation.checked_bytes(RAW,body_entry)
        for index, export in enumerate(package['exports'], 1):
            properties = props(export)
            reference = properties.get('StaticMesh', '').split('.', 1)[0]
            if reference not in by_path:
                continue
            if export['class']=='/Script/DFMGameplay.DFMDesStaticMeshComponent' and not primary_mesh(package,index,export):
                continue
            if properties.get('bHiddenInGame') or properties.get('bVisible') is False:
                continue
            if export['outer'] > 0 and props(package['exports'][export['outer']-1]).get('bHidden'):
                continue
            mesh = by_path[reference]
            component = component_matrix(package,index)
            local = preparation.pc_instance_matrices(package,export,body)[0] if 'Instanced' in export['class'] else [np.eye(4)]
            lo, hi = mesh['bounds_min_m'], mesh['bounds_max_m']
            corners = np.asarray([[x,y,z] for x in (lo[0],hi[0]) for y in (lo[1],hi[1]) for z in (lo[2],hi[2])])
            for instance_index,local_matrix in enumerate(local):
                matrix = convert @ component @ local_matrix @ np.linalg.inv(convert)
                if not np.isfinite(matrix).all() or abs(np.linalg.det(matrix[:3, :3])) < 1e-10:
                    raise ValueError('Invalid source component transform')
                identity = (mesh['id'], tuple(np.round(matrix.ravel(), 5)))
                if identity in seen:
                    duplicates += 1
                    continue
                seen.add(identity)
                world = corners @ matrix[:3,:3].T + matrix[:3,3]
                instances.append(dict(id=f'{package_id}_C{index}_I{instance_index}', asset=reference, mesh_id=mesh['id'],
                                  package=package['asset_path'], component=index, component_name=export['name'],
                                  instance=instance_index, is_native_instance='Instanced' in export['class'], matrix_blender=matrix.tolist(),
                                  world_bounds=[world.min(axis=0).tolist(), world.max(axis=0).tolist()],
                                  scene_group=package['asset_path'].split('/Retrowar/',1)[1].split('/')[0], render_role='source_geometry',
                                  mesh_reference_source='blueprint_archetype' if (package['asset_path'],index) in inherited else 'serialized_component'))
    report = dict(source_platform='PC', source_client_version='1.101.37119.18', instances=instances, failures=[],
                  complete_game_level=False, default_buildings_recovered=len(buildings), inherited_mesh_components=len(evidence),
                  skipped_duplicates=duplicates, inspected_scene_layers=len(scenes), inspected_blueprints=len(blueprints),
                  scope='PC source LA and InterActors layers, exact imported primary blueprint archetypes; initial intact state only',
                  placement_source='Serialized PC world root transforms; no HLOD, proxy, bounds-derived or invented surfaces')
    extraction.write_json(DATA/'assembly-manifest.json', report)
    print(json.dumps({'source': str(DATA), 'meshes': len(by_path), 'instances': len(instances),
                      'buildings_recovered': len(buildings), 'inherited_mesh_components':len(evidence),
                      'duplicates_skipped': duplicates}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
