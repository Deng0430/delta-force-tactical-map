"""Recover selected maps' native H0 batches without changing the white scenes.

Asset names are bounded lexical candidates, not decrypted directory entries.
Every placement comes from a serialized component and native instance matrix.
"""
import collections
import argparse
import hashlib
import json
from pathlib import Path
import re

import numpy as np
from scipy.spatial import cKDTree

from assemble_cracked_buildings import component_matrix,instance_matrices,C,CI
from extract_selected_maps import write_json
from project_paths import RESOURCES
from recover_cracked_body_materials import vertex_attributes
from recover_map_layout import world_path

ROOT=RESOURCES/'maps/derail'
RAW=ROOT/'plain-main'
OUT=ROOT/'detail-data'
MAP_KEY='derail'
WORLD='Derail'


def runtime_path(package):
    path=world_path(package)
    if path:return path
    candidates=[n for n in package['names'] if n.startswith('/Game/Maps/BuildMaps/'+WORLD+'/Runtime/Batch_HQ') and '.' not in n]
    return candidates[0] if len(candidates)==1 else None


def native_normals(data,info,stream):
    count=info['vertex_count'];stride=stream['tangent_element_size']
    if stride==8:
        packed=np.frombuffer(data,np.uint8,count=count*8,offset=stream['tangent_offset']).reshape(count,8)
        normal=np.maximum(packed[:,4:7].copy().view(np.int8).astype(np.float32)/127,-1)
        method='UE FPackedNormal SNORM8 TangentZ; reflect Y into Blender'
    elif stride==16:
        packed=np.frombuffer(data,'<i2',count=count*8,offset=stream['tangent_offset']).reshape(count,8)
        normal=np.maximum(packed[:,4:7].astype(np.float32)/32767,-1)
        method='UE high precision SNORM16 TangentZ; reflect Y into Blender'
    else:raise ValueError('Unsupported tangent stride')
    length=np.linalg.norm(normal,axis=1)
    valid=np.isfinite(normal).all(axis=1)&(length>.95)&(length<1.05)
    if not valid.all():
        return None,{'source_normals_applied':False,'valid_unit_normal_fraction':float(valid.mean()),'method_attempted':method}
    normal/=length[:,None];normal[:,1]*=-1
    return normal,{'source_normals_applied':True,'valid_unit_normal_fraction':1.,'method':method,
                   'max_before_normalization_unit_error':float(np.max(np.abs(length-1)))}


def category(asset):
    name=asset.rsplit('/',1)[-1].lower()
    if any(t in name for t in ('decal','landscapedecal')):return 'decal_mesh'
    if any(t in name for t in ('rock','cliff','nature_','vegetation','tree_','grass_')):return 'rocks_and_nature'
    if any(t in name for t in ('rail','road','bridge')):return 'roads_and_rail'
    if re.fullmatch(r'sm_batchh0_[0-9a-f]{32}',name) or 'building' in name:return 'buildings'
    return 'fixtures_and_props'


def main():
    OUT.mkdir(exist_ok=True);(OUT/'geometry').mkdir(exist_ok=True);(OUT/'attributes').mkdir(exist_ok=True)
    packages=json.loads((RAW/'package-metadata.json').read_text(encoding='utf-8'))['packages']
    sequence=json.loads((ROOT/'pak-records.json').read_text(encoding='utf-8'))['records']
    buffers=json.loads((RAW/'static-buffer-report.json').read_text(encoding='utf-8'))['buffers']
    by_record=collections.defaultdict(list)
    for item in buffers:by_record[item['source_record']].append(item)
    heads=[r['record'] for r in sequence if r['encrypted']]
    groups=[]
    for start,end in zip(heads,heads[1:]+[len(sequence)]):
        choices=[b for number in range(start+1,end) for b in by_record[number]]
        if choices:groups.append({'start':start,'end':end,'best':max(choices,key=lambda b:b['vertex_count']),
                                 'lowest':min(choices,key=lambda b:b['vertex_count'])})
    runs=[]
    for item in groups:
        if not runs or runs[-1][-1]['end']!=item['start']:runs.append([])
        runs[-1].append(item)
    references=collections.defaultdict(set)
    for package in packages:
        for export in package['exports']:
            for prop in export.get('properties',[]):
                ref=prop.get('value','')
                if prop['name']=='StaticMesh' and isinstance(ref,str) and ref.startswith('/Game/Maps/BuildMaps/'+WORLD+'/Batch/'):
                    asset=ref.split('.')[0];references[asset.rsplit('/',1)[0]].add(asset)
                if prop['name']=='StaticMesh' and isinstance(ref,str) and ref.startswith('/Game/PCG/'+WORLD+'/'):
                    asset=ref.split('.')[0];references['/Game/PCG/'+WORLD].add(asset)
    associations={};group_reports=[];mesh_definitions={};chosen_runs=[];unassociated_groups=[]
    for prefix,refs in sorted(references.items()):
        candidates=[run for run in runs if len(run)==len(refs)]
        if len(candidates)!=1:
            if MAP_KEY!='derail' and prefix.startswith('/Game/PCG/'):
                unassociated_groups.append({'prefix':prefix,'references':len(refs),'reason':'No unique complete source run; no ordinal guess applied.'})
                continue
            raise ValueError('Ambiguous mesh run: '+prefix)
        run=candidates[0];chosen_runs.append(run[0]['start'])
        for asset,item in zip(sorted(refs,key=str.lower),run):
            info=item['best'];associations[asset]={'asset':asset,'header_record':item['start'],'end_record':item['end'],
                'source_record':info['source_record'],'mesh_id':Path(info['source']).stem,
                'category':category(asset),'group':prefix.split('/POI/')[1].split('/')[0] if '/POI/' in prefix else prefix.split('/Theme/')[1].split('/')[0] if '/Theme/' in prefix else 'PCG',
                'highest_batch_level':asset.rsplit('/',1)[-1].startswith('SM_BatchH0_') or asset.startswith('/Game/PCG/'+WORLD+'/'),
                'name_from_decrypted_index':False,'lowest_buffer':item['lowest']}
            if not associations[asset]['highest_batch_level']:continue
            data=(RAW/info['source']).read_bytes()
            if hashlib.sha256(data).hexdigest()!=info['source_sha256']:raise ValueError('Source buffer hash changed')
            vertices=np.frombuffer(data,'<f4',count=info['vertex_count']*3,offset=info['vertex_offset']).reshape(-1,3).copy()
            faces=np.frombuffer(data,'<u4' if info['index_stride']==4 else '<u2',count=info['triangle_count']*3,offset=info['index_offset']).reshape(-1,3).astype(np.uint32)
            vertices*=np.array([.01,-.01,.01],np.float32);faces=faces[:,[0,2,1]]
            ident=associations[asset]['mesh_id'];geometry=OUT/'geometry'/(ident+'.npz')
            if geometry.exists():
                with np.load(geometry,allow_pickle=False) as old:
                    if not np.array_equal(old['vertices'],vertices) or not np.array_equal(old['faces'],faces):raise ValueError('Refusing to overwrite changed geometry')
            else:np.savez_compressed(geometry,vertices=vertices,faces=faces)
            uv,colours,stream=vertex_attributes(data,info)
            if not np.isfinite(uv[:,0]).all():raise ValueError('Non-finite source UV0')
            normals,normal_report=native_normals(data,info,stream)
            attributes=OUT/'attributes'/(ident+'.npz')
            np.savez_compressed(attributes,uv0=uv[:,0],colours=colours if colours is not None else np.empty((0,4),np.uint8),
                                normals=normals if normals is not None else np.empty((0,3),np.float32))
            mesh_definitions[ident]={**info,'id':ident,'geometry':str(geometry.relative_to(OUT)),
                                     'attributes':str(attributes.relative_to(OUT)),'stream':stream,'normals':normal_report}
        group_reports.append({'prefix':prefix,'reference_count':len(refs),'source_asset_count':len(run),
                              'record_span':[run[0]['start'],run[-1]['end']],
                              'h0_count':sum(a['highest_batch_level'] for a in associations.values() if a['asset'].startswith(prefix+'/'))})
    if chosen_runs!=sorted(chosen_runs):raise ValueError('Group order contradicts source lexical order')
    placements=[];native_checks=[];skipped=collections.Counter();failures=[];seen=set();unresolved=collections.Counter()
    for package in packages:
        level=runtime_path(package)
        if not level or not level.startswith('/Game/Maps/BuildMaps/'+WORLD+'/Runtime/Batch_HQ'):continue
        data=None
        for number,export in enumerate(package['exports'],1):
            props={p['name']:p.get('value') for p in export.get('properties',[])}
            ref=props.get('StaticMesh','').split('.')[0]
            if not ref:continue
            association=associations.get(ref)
            if association is None:
                unresolved[ref]+=1;continue
            if not association['highest_batch_level']:
                skipped['lower_batch_level']+=1;continue
            parent=package['exports'][export['outer']-1] if export['outer']>0 else None
            parent_props={p['name']:p.get('value') for p in parent.get('properties',[])} if parent else {}
            if props.get('bHiddenInGame') or parent_props.get('bHidden'):
                skipped['source_hidden']+=1;continue
            try:
                component=component_matrix(package,number)
                native='Instanced' in export['class']
                if native:
                    if data is None:data=(RAW/package['export_source']).read_bytes()
                    matrices,check=instance_matrices(package,export,data)
                    native_checks.append({'package':package['record'],'component':number,**check})
                else:matrices=[np.eye(4)]
            except ValueError as error:
                failures.append({'package':package['record'],'component':number,'asset':ref,'error':str(error)});continue
            for ordinal,matrix in enumerate(matrices):
                world=C@component@matrix@CI;key=(ref,tuple(np.round(world.ravel(),5)))
                if key in seen:skipped['same_asset_same_transform']+=1;continue
                if not np.isfinite(world).all():raise ValueError('Non-finite source placement')
                seen.add(key)
                placements.append({'id':f"P{package['record']}_C{number}_I{ordinal}",
                                   'asset':ref,'mesh_id':association['mesh_id'],'group':association['group'],
                                   'category':association['category'],'matrix_blender':world.tolist(),
                                   'package_record':package['record'],'component_export_index':number,
                                   'is_native_instance':native,'instance_index':ordinal,'level':level})
    # Cross-check inferred name groups against independent placed HLOD points.
    hlod=json.loads((ROOT/'source-data/hlod-layout.json').read_text(encoding='utf-8'))
    library={m['id']:m for m in json.loads((ROOT/'source-data/mesh-manifest.json').read_text(encoding='utf-8'))['meshes']}
    coarse=[]
    for item in hlod['associations']:
        if item['group']!=hlod['main_group']:continue
        geometry=np.load(ROOT/'source-data'/library[item['id']]['geometry'],allow_pickle=False)
        vertices=geometry['vertices'][np.unique(geometry['faces'])];matrix=np.asarray(item['matrix_blender'])
        coarse.append(vertices@matrix[:3,:3].T+matrix[:3,3])
    tree=cKDTree(np.concatenate(coarse));surface=[]
    for item in placements:
        association=associations[item['asset']];low=association['lowest_buffer']
        data=(RAW/low['source']).read_bytes()
        vertices=np.frombuffer(data,'<f4',count=low['vertex_count']*3,offset=low['vertex_offset']).reshape(-1,3).copy()
        vertices*=np.array([.01,-.01,.01],np.float32);matrix=np.asarray(item['matrix_blender'])
        world=vertices@matrix[:3,:3].T+matrix[:3,3];distances=tree.query(world[::max(1,len(world)//600)])[0]
        surface.append({'placement_id':item['id'],'asset':item['asset'],'median_nearest_hlod_vertex_m':float(np.median(distances)),
                        'fraction_vertices_within_2m':float(np.mean(distances<2)),
                        'note':'Vertex proximity is an association audit, not a triangle-surface accuracy claim.'})
    report={'map':MAP_KEY,'groups':group_reports,'associations':associations,'mesh_definitions':mesh_definitions,
            'placements':placements,'native_instance_arrays':native_checks,'source_failures':failures,'skipped':dict(skipped),
            'unresolved_external_mesh_references':dict(unresolved),'unassociated_groups':unassociated_groups,'counts':dict(collections.Counter(p['category'] for p in placements)),
            'source_names_from_decrypted_index':False,'complete_game_level':False,
            'method':'Unique count/order-bounded source asset runs, original components and native matrices; HLOD vertex cross-check recorded separately.'}
    write_json(OUT/'assembly-manifest.json',report);write_json(OUT/'hlod-proximity-audit.json',{'placements':surface})
    print(json.dumps({'native_detail_assets':len(mesh_definitions),
                      'h0_batch_assets':sum(a['highest_batch_level'] and a['group']!='PCG' for a in associations.values()),
                      'placements':len(placements),'native_arrays':len(native_checks),
                      'counts':report['counts'],'source_failures':failures,'skipped':dict(skipped),
                      'proximity_median_quantiles_m':np.quantile([r['median_nearest_hlod_vertex_m'] for r in surface],[0,.25,.5,.75,.9,1]).tolist(),
                      'external_reference_assets':len(unresolved)},ensure_ascii=False,indent=2),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map',choices=('derail','fault','colosseum'),default='derail')
    args=parser.parse_args();MAP_KEY=args.map;WORLD={'derail':'Derail','fault':'Fault','colosseum':'Colosseum'}[MAP_KEY]
    ROOT=RESOURCES/'maps'/MAP_KEY;RAW=ROOT/'plain-main';OUT=ROOT/'detail-data'
    main()
