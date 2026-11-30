"""Inventory other Retrowar scene layers without treating proxies/states as roofs."""
from pathlib import Path as _WorkspacePath
import sys as _workspace_sys
_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))
from workspace_paths import APP_2D, APP_3D, CURATED, resource_path
import collections
import gzip
import hashlib
import json
from pathlib import Path
import re
import sys

sys.dont_write_bytecode = True
sys.stdout.reconfigure(encoding='utf-8')
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
TOOLS = Path(str(APP_3D / 'scripts'))
BASE = TOOLS.parent/'resources/pc-1.101.37119.18/maps/trench'
OUTPUT = ROOT/'source/PC提取资源/堑壕战/建筑高度补充'
sys.path.insert(0,str(TOOLS))
import extract_pc_trench as ext
from inspect_cracked_detail import component_matrix
sys.path.insert(0,str(ROOT/'scripts'))
from importlib import import_module
height_generator = import_module('generate-trench-surface-heights')


def main():
    ext.OUT = OUTPUT/'其他层原始资源'
    ext.OUT.mkdir(exist_ok=True)
    assets = ext.Assets()
    catalog = []
    for file in assets.files:
        with gzip.open(file,'rt',encoding='utf-8') as handle:
            index = json.load(handle)
        catalog.extend(dict(path=entry['path'],bytes=entry['unpacked_bytes'],pak=index['pak'])
                       for entry in index['matches'] if '/Maps/' in entry['path'] and 'Retrowar' in entry['path'] and entry['path'].endswith('.umap'))
    selected = [item['path'] for item in catalog if any(part in item['path'] for part in (
        '/Decorations_SQ/','/Decorations_SSQ/','/InterActors/ConBreakable/',
        '/FortifyInteractor/','/GameplayInteractors/','/GenericConfig/'))
        or item['path'].endswith('/Retrowar_FixedWeapon.umap')]
    wanted = [path.rsplit('.',1)[0]+suffix for path in selected for suffix in ('.umap','.uexp')]
    assets.lookup(wanted=wanted)
    assets.extract_entries([assets.entries[path.casefold()] for path in wanted], 'remaining source layer audit')
    known = set()
    for path in (BASE/'source-data/assembly-manifest.json',OUTPUT/'source-data/assembly-manifest.json'):
        for item in json.loads(path.read_text('utf-8'))['instances']:
            known.add((item['asset'],tuple(np.round(np.asarray(item['matrix_blender']).ravel(),5))))
    convert=np.diag([.01,-.01,.01,1])
    results=[]
    for path in selected:
        head,body=(ext.OUT/assets.manifest[(path.rsplit('.',1)[0]+suffix).casefold()]['file'] for suffix in ('.umap','.uexp'))
        package=ext.decode_scene(head,body,path)
        references=[]
        for index,export in enumerate(package['exports'],1):
            properties={tag['name']:tag.get('value') for tag in export.get('properties',[])}
            reference=properties.get('StaticMesh','').split('.',1)[0]
            if not reference.startswith('/Game/'):
                continue
            matrix=convert@component_matrix(package,index)@np.linalg.inv(convert)
            hidden=bool(properties.get('bHiddenInGame') or properties.get('bVisible') is False)
            identity=(reference,tuple(np.round(matrix.ravel(),5)))
            duplicate=identity in known
            references.append(dict(component=index,asset=reference,source_hidden=hidden,already_present=duplicate,
                                   excluded_by_surface_filter=bool(height_generator.EXCLUDE.search(reference)),
                                   world_origin_m=matrix[:3,3].tolist()))
        if '/Decorations_S' in path:
            category='alternative_quality';decision='Do not union lower-quality replacements into the high-quality baseline'
        elif '/FortifyInteractor/' in path:
            category='conditional_fortification';decision='Construction state must be resolved at runtime; not baked as an always-present surface'
        elif '/ConBreakable/' in path:
            category='connected_breakables';decision='Recover exact primary blueprint mesh defaults and deduplicate against InterActors source components'
        elif '/GameplayInteractors/' in path or '/Retrowar_FixedWeapon.' in path:
            category='gameplay_interactors';decision='Interactable actors; independently audit model references'
        else:
            category='generic_config';decision='Config, blockers and effects; independently audit model references'
        results.append(dict(path=path,category=category,decision=decision,
                            classes=dict(collections.Counter(e['class'] for e in package['exports'])),
                            property_failures=package['property_failures'],static_meshes=references,
                            source_header_sha256=hashlib.sha256(head.read_bytes()).hexdigest(),
                            source_body_sha256=hashlib.sha256(body.read_bytes()).hexdigest()))
    unresolved=[dict(layer=item['path'],**ref) for item in results for ref in item['static_meshes']
                if not ref['already_present'] and not ref['source_hidden'] and not ref['excluded_by_surface_filter']]
    groups=collections.Counter('/'.join(item['path'].split('/Content/Maps/',1)[1].split('/')[:-1]) for item in catalog)
    report=dict(source_platform='PC',map='trench',source_client_version='1.101.37119.18',
                indexed_scene_layer_count=len(catalog),indexed_scene_groups=dict(groups),
                inspected_additional_layers=len(results),categories=dict(collections.Counter(item['category'] for item in results)),
                layers=results,nonduplicated_unfiltered_explicit_meshes=unresolved,
                representation_policy={
                    'source_geometry':'Base near-scene groups plus source LA/InterActors layers and exact primary blueprint archetypes',
                    'HLOD':'Duplicate simplified distant representation, not additional buildings',
                    'PhysicsProxy':'Collision/streaming representation; not replaced by object bounding boxes',
                    'Occluder':'Occlusion helpers, not physical walkable surfaces',
                    'Foliage':'Vegetation and thin/decorative assets excluded',
                    'damage_states':'Destroyed sections/edge models and conditional fortifications are not added to the initial intact state'})
    ext.write_json(OUTPUT/'其他场景层核对.json',report)
    print(json.dumps({key:report[key] for key in ('indexed_scene_layer_count','inspected_additional_layers','categories')},ensure_ascii=False))
    print('EXPLICIT_MESH_REVIEW',json.dumps(dict(collections.Counter(
        item['category'] for item in results for ref in item['static_meshes']
        if not ref['already_present'] and not ref['source_hidden'] and not ref['excluded_by_surface_filter'])),ensure_ascii=False))


if __name__=='__main__':
    main()
