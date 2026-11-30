"""Resolve all base-map near-detail building batches and their instances.

Names are inferred from contiguous lexical groups, not decrypted directory data.
Placement always comes from plaintext components and native instance matrices.
"""
import collections
import json
from pathlib import Path
import re
import struct

import numpy as np

from inspect_cracked_detail import component_matrix

BASE = Path(__file__).resolve().parents[1]
SOURCE = BASE / 'resources' / 'backup-20261109111225'
RAW = SOURCE / 'plain-chunk82'
OUT = BASE / 'resources' / 'exports-cracked-detailed-v2'
C = np.diag([.01, -.01, .01, 1])
CI = np.linalg.inv(C)


def instance_matrices(package, export, data):
    properties = {p['name']:p for p in export['properties']}
    expected = None
    if 'PerInstanceBuildDataIds' in properties:
        expected = struct.unpack_from('<i',data,properties['PerInstanceBuildDataIds']['data_offset'])[0]
    start = export['native_offset']
    end = export['serial_offset']-package['header_size']+export['serial_size']
    matches = []
    for m in re.finditer(b'\x40\x00\x00\x00', data[start:end]):
        pos = start+m.start()
        if pos+8>end:
            continue
        count = struct.unpack_from('<i',data,pos+4)[0]
        if not 1<=count<=10000 or pos+8+count*64>end or (expected is not None and count!=expected):
            continue
        matrices = np.frombuffer(data,dtype='<f4',count=count*16,offset=pos+8).reshape(count,4,4).copy()
        if not np.isfinite(matrices).all() or not np.allclose(matrices[:,:,3],[0,0,0,1],atol=1e-6):
            continue
        axes = matrices[:,:3,:3]
        norms = np.linalg.norm(axes,axis=2)
        if np.any(norms<.001) or np.any(norms>100) or np.max(np.abs(matrices[:,3,:3]))>1e7:
            continue
        unit = axes/norms[:,:,None]
        if np.max(np.abs(unit@unit.transpose(0,2,1)-np.eye(3)))>.002:
            continue
        matches.append((pos,matrices.transpose(0,2,1)))
    if len(matches)!=1:
        raise ValueError(f'Expected unique native FMatrix array, found {len(matches)}; GUID array count={expected}')
    offset,matrices = matches[0]
    return matrices,{'native_matrix_array_offset':offset,'instance_count':len(matrices),
                     'per_instance_guid_count':expected,'stride':64,'affine_and_orthogonal_verified':True}


def map_path(package):
    world = next((e['name'] for e in package['exports'] if e['class']=='/Script/Engine.World'),None)
    names = [n for n in package['names'] if n.startswith('/Game/') and n.endswith('/'+world)] if world else []
    return names[0] if len(names)==1 else None


def runtime_path(package):
    path=map_path(package)
    if path:
        return path
    # Some package names serialize a numeric FName suffix separately; retain the
    # unique explicit Runtime path rather than dropping that whole map package.
    candidates=[n for n in package['names'] if n.startswith('/Game/Maps/BuildMaps/') and '/Runtime/Batch_HQ' in n]
    return candidates[0] if len(candidates)==1 else None


def mesh_category(path, mesh):
    name = path.rsplit('/',1)[-1]
    if 'decal' in name.lower():
        return 'texture_decal_not_white_geometry'
    if any(s in name.lower() for s in ('nature_','vegetation','foliage','grass_','tree_')):
        return 'nature_kept_as_hlod'
    size = np.array(mesh['bounds_max_m'])-mesh['bounds_min_m']
    if re.fullmatch(r'SM_BatchH0_[0-9A-F]{32}',name):
        return 'merged_building' if size[2]>4 and max(size[:2])>8 else 'merged_architecture_parts'
    if '_Building_' in name and 'Window_' not in name and size[2]>2:
        return 'named_building'
    return 'architectural_fixture_or_prop'


def main():
    packages = json.loads((RAW/'package-metadata.json').read_text(encoding='utf-8'))['packages']
    seq = json.loads((SOURCE/'sequential-resource-records.json').read_text(encoding='utf-8'))['targets'][0]['records']
    heads = [i for i,a in enumerate(seq[:2621]) if a['encrypted']]
    manifest = json.loads((OUT/'mesh-manifest.json').read_text(encoding='utf-8'))
    meshes = {int(m['id'].split('-')[1]):m for m in manifest['meshes']}
    paths = sorted({v['value'].split('.')[0] for p in packages for e in p['exports'] for v in e.get('properties',[])
                    if v['name']=='StaticMesh'},key=str.lower)
    warehouse_heads=[i for i,a in enumerate(seq) if a['encrypted'] and 12949<i<13159][-52:]+[13159]
    definitions = [('/Game/Maps/BuildMaps/Cracked/Batch/POI/Cracked/Bake/Mesh/',heads[403:403+570]),
                   ('/Game/Maps/BuildMaps/Cracked/Batch/Theme/POI-Cracked-Aux/Bake/Mesh/',heads[991:991+75]),
                   ('/Game/Maps/BuildMaps/Cracked_Warehouse/Batch/Bake/Mesh/',warehouse_heads)]
    associations, group_report, missing_buffers = {}, [], []
    for prefix,boundaries in definitions:
        refs = [s for s in paths if s.startswith(prefix)]
        count=len(boundaries)-1
        record_range=[boundaries[0],boundaries[-1]]
        assert len(refs)==count
        for i,ref in enumerate(refs):
            start,end = boundaries[i:i+2]
            choices = [meshes[n] for n in range(start+1,end) if n in meshes]
            if not choices:
                missing_buffers.append({'asset':ref,'records':[start,end]})
                continue
            mesh = max(choices,key=lambda m:m['vertex_count'])
            category=mesh_category(ref,mesh)
            if '/Cracked_Warehouse/' in ref and any(s in ref for s in ('_Steelframe_', '_InterWall_', '_ExterWall_')) and category!='texture_decal_not_white_geometry':
                category='architectural_fixture_or_prop'
            associations[ref] = {'mesh_id':mesh['id'],'category':category,
                                 'source_header_record':start,'source_group_end':end,
                                 'vertex_layout_field':mesh['vertex_layout_field'],
                                 'name_from_direct_pak_index':False,'mesh':mesh}
        group_report.append({'prefix':prefix,'reference_count':len(refs),'source_header_count':count,'record_range':record_range})
    anchors = sorted((p['record'],map_path(p)) for p in packages if map_path(p))
    assert all(a[1].lower()<=b[1].lower() for a,b in zip(anchors,anchors[1:]))
    instances, failures, skipped, seen = [],[],collections.Counter(),set()
    native_checks=[]
    for package in packages:
        level = runtime_path(package)
        if not level or not any(level.startswith(prefix) for prefix in ('/Game/Maps/BuildMaps/Cracked/Runtime/Batch_HQ','/Game/Maps/BuildMaps/Cracked_Warehouse/Runtime/Batch_HQ')):
            continue
        data = (RAW/package['export_source']).read_bytes()
        for index,export in enumerate(package['exports'],1):
            props = {p['name']:p.get('value') for p in export.get('properties',[])}
            ref = props.get('StaticMesh','').split('.')[0]
            if 'SM_BatchH0_' not in ref or ref not in associations:
                continue
            a=associations[ref]
            if a['category'] in ('nature_kept_as_hlod','texture_decal_not_white_geometry') or props.get('bHiddenInGame'):
                skipped[a['category'] if not props.get('bHiddenInGame') else 'hidden_in_game']+=1
                continue
            outer = export['outer']
            if outer>0:
                parent_props={p['name']:p.get('value') for p in package['exports'][outer-1].get('properties',[])}
                if parent_props.get('bHidden'):
                    skipped['hidden_actor']+=1
                    continue
            try:
                component=component_matrix(package,index)
                if 'Instanced' in export['class']:
                    local,check=instance_matrices(package,export,data)
                    native_checks.append({'package':package['record'],'component':index,**check})
                else:
                    local=[np.eye(4)]
            except ValueError as error:
                failures.append({'package':package['record'],'component':index,'asset':ref,'error':str(error)})
                continue
            for instance_index,matrix in enumerate(local):
                transform=C@component@matrix@CI
                key=(a['mesh_id'],tuple(np.round(transform.ravel(),4)))
                if key in seen:
                    skipped['same_asset_same_transform']+=1
                    continue
                seen.add(key)
                info=a['mesh']
                lo,hi=np.array(info['bounds_min_m']),np.array(info['bounds_max_m'])
                corners=np.array([[x,y,z] for x in [lo[0],hi[0]] for y in [lo[1],hi[1]] for z in [lo[2],hi[2]]])
                world=corners@transform[:3,:3].T+transform[:3,3]
                r={'id':f"P{package['record']}_C{index}_I{instance_index}",'asset':ref,
                   'mesh_id':a['mesh_id'],'category':a['category'],'matrix_blender':transform.tolist(),
                   'sublevel':'warehouse' if '/Cracked_Warehouse/' in level else 'base',
                   'package_record':package['record'],'component_export_index':index,'instance_index':instance_index,
                   'is_native_instance':'Instanced' in export['class'],'level':level,'component_name':export['name'],
                   'world_bounds':[world.min(axis=0).tolist(),world.max(axis=0).tolist()]}
                assert np.abs(world).max()<5000,('Outlier placement',r['id'])
                instances.append(r)
    report={'groups':group_report,'path_anchors_in_lexical_order':len(anchors),'missing_buffers':missing_buffers,
            'associations':{k:{n:v for n,v in a.items() if n!='mesh'} for k,a in associations.items()},
            'instances':instances,'counts':dict(collections.Counter(r['category'] for r in instances)),
            'sublevel_counts':dict(collections.Counter(r['sublevel'] for r in instances)),
            'native_instance_array_checks':native_checks,'skipped':dict(skipped),'failures':failures,
            'name_mapping_method':'Contiguous lexical group candidates, cross-check by source geometry and placed HLOD surfaces, not a decrypted Pak index',
            'complete_game_level':False}
    (OUT/'assembly-manifest.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps({'instances':len(instances),'counts':report['counts'],'source_meshes':len({r['mesh_id'] for r in instances}),
                      'sublevels':report['sublevel_counts'],'native_arrays':len(native_checks),'missing_buffers':missing_buffers,'failures':failures,'skipped':report['skipped']},indent=2),flush=True)


if __name__=='__main__':
    main()
