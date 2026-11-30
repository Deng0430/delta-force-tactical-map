"""Parse extracted map packages and export validated native render buffers.

Anonymous local meshes are NOT placed into a made-up level. HLOD association
and CDLOD reconstruction are separate steps, with their own validation.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import struct
import time

import numpy as np

from extract_selected_maps import MAPS, write_json
from project_paths import RESOURCES
from read_plain_unreal_packages import read_package, read_properties
from probe_static_mesh_buffers import read_buffer, SIGNATURE


def parse_packages(raw,extraction):
    records={r['record']:r for r in extraction['records'] if 'error' not in r}
    packages=[];failures=[];property_failures=[]
    for item in extraction['records']:
        if not item.get('starts_with_unreal_package_tag'):continue
        try:
            package,fname,resolve=read_package((raw/item['output']).read_bytes())
            package.update(record=item['record'],source=item['output'])
            maximum=max((e['serial_offset']+e['serial_size'] for e in package['exports']),default=package['header_size'])
            package['expected_export_bytes']=maximum-package['header_size']+4
            adjacent=records.get(item['record']+(-1 if package['is_map'] else 1))
            paired=adjacent is not None and adjacent.get('ends_with_unreal_package_tag') and adjacent['bytes']==package['expected_export_bytes']
            package['export_pair_verified']=bool(paired)
            if paired:
                package['export_source']=adjacent['output'];payload=(raw/adjacent['output']).read_bytes()
                for number,export in enumerate(package['exports']):
                    begin=export['serial_offset']-package['header_size']
                    try:
                        props,end=read_properties(payload,begin,begin+export['serial_size'],fname,resolve)
                        export['properties']=props;export['native_offset']=end
                    except (ValueError,IndexError,struct.error) as error:
                        property_failures.append({'record':item['record'],'export':number,'class':export['class'],'error':str(error)})
            packages.append(package)
        except (ValueError,IndexError,UnicodeError,struct.error) as error:
            failures.append({'record':item['record'],'error':str(error)})
    classes=collections.Counter(e['class'] for p in packages for e in p['exports'])
    world_paths=[]
    for package in packages:
        world=next((e['name'] for e in package['exports'] if e['class']=='/Script/Engine.World'),None)
        if not world:continue
        paths=[n for n in package['names'] if n.startswith('/Game/Maps/') and n.endswith('/'+world)]
        if len(paths)==1:world_paths.append({'record':package['record'],'path':paths[0]})
    groups=collections.Counter(p['path'].split('/Runtime/')[0] for p in world_paths if '/Runtime/' in p['path'])
    summary={'plaintext_headers':len(packages),'package_errors':len(failures),'maps':sum(p['is_map'] for p in packages),
             'verified_export_pairs':sum(p['export_pair_verified'] for p in packages),'exports':sum(len(p['exports']) for p in packages),
             'property_errors':len(property_failures),'classes':dict(classes),'runtime_world_groups':dict(groups)}
    write_json(raw/'package-metadata.json',{'summary':summary,'packages':packages,'world_paths':world_paths,
                                          'package_errors':failures,'property_errors':property_failures})
    print('PACKAGES '+json.dumps({k:v for k,v in summary.items() if k!='classes'},ensure_ascii=False),flush=True)
    return summary


def scan_buffers(raw,extraction):
    buffers=[];errors=collections.Counter();candidates=0;started=time.monotonic()
    good=[r for r in extraction['records'] if 'error' not in r]
    for number,item in enumerate(good):
        if item['bytes']<100:continue
        data=(raw/item['output']).read_bytes()
        for match in SIGNATURE.finditer(data):
            candidates+=1
            try:
                buffer=read_buffer(data,match.start(),allow_extended_layout=True)
                buffer.update(source=item['output'],source_record=item['record'],source_sha256=item['sha256'])
                buffers.append(buffer)
            except (ValueError,struct.error) as error:errors[str(error)]+=1
        if number and number%1500==0:print(json.dumps({'stage':'scan_buffers','files':number,'buffers':len(buffers),'seconds':round(time.monotonic()-started,1)}),flush=True)
    report={'candidate_count':candidates,'validated_buffers':len(buffers),'source_files':len({b['source'] for b in buffers}),
            'extended_vertex_layout_supported':True,'errors':dict(errors),'buffers':buffers,
            'world_transforms_recovered':False,'object_names_recovered':False}
    write_json(raw/'static-buffer-report.json',report)
    print('BUFFERS '+json.dumps({k:v for k,v in report.items() if k not in ('buffers','errors')}),flush=True)
    return buffers


def export_mesh_library(raw,source,buffers):
    geometry=source/'geometry';geometry.mkdir(parents=True,exist_ok=True)
    best={}
    for buffer in buffers:
        if buffer['source'] not in best or buffer['vertex_count']>best[buffer['source']]['vertex_count']:best[buffer['source']]=buffer
    meshes=[];seen=set()
    for buffer in sorted(best.values(),key=lambda b:b['source_record']):
        data=(raw/buffer['source']).read_bytes()
        if hashlib.sha256(data).hexdigest()!=buffer['source_sha256']:raise ValueError('Source changed during mesh extraction.')
        vertices=np.frombuffer(data,dtype='<f4',count=buffer['vertex_count']*3,offset=buffer['vertex_offset']).reshape(-1,3).copy()
        faces=np.frombuffer(data,dtype='<u4' if buffer['index_stride']==4 else '<u2',
                            count=buffer['triangle_count']*3,offset=buffer['index_offset']).reshape(-1,3).astype(np.uint32)
        digest=hashlib.sha256(vertices.tobytes()+faces.tobytes()).hexdigest()
        if digest in seen:continue
        seen.add(digest);vertices*=np.array([.01,-.01,.01],np.float32);faces=faces[:,[0,2,1]]
        name=buffer['source'].removesuffix('.bin');destination=geometry/(name+'.npz')
        if destination.exists():
            old=np.load(destination,allow_pickle=False)
            if not np.array_equal(old['vertices'],vertices) or not np.array_equal(old['faces'],faces):raise ValueError('Changed existing geometry; refusing overwrite.')
        else:np.savez_compressed(destination,vertices=vertices,faces=faces)
        meshes.append({**buffer,'id':name,'geometry':'geometry/'+name+'.npz','geometry_sha256':digest,
                       'bounds_min_m':vertices.min(axis=0).astype(float).tolist(),'bounds_max_m':vertices.max(axis=0).astype(float).tolist(),
                       'original_name':None,'placement_verified':False})
    report={'source':str(raw),'mesh_buffer_count':len(buffers),'one_lod_per_record_after_exact_dedup':len(meshes),
            'coordinate_conversion':'UE cm (x,y,z) -> Blender m (x,-y,z); triangle winding reversed',
            'complete_level':False,'asset_name_to_mesh_link_verified':False,'meshes':meshes}
    write_json(source/'mesh-manifest.json',report)
    print('MESH_LIBRARY '+json.dumps({'meshes':len(meshes),'vertices':sum(m['vertex_count'] for m in meshes),
                                    'triangles':sum(m['triangle_count'] for m in meshes)}),flush=True)
    return report


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--map',required=True,choices=tuple(MAPS))
    parser.add_argument('--reuse-buffers',action='store_true');args=parser.parse_args()
    root=RESOURCES/'maps'/args.map;raw=root/'plain-main';source=root/'source-data';source.mkdir(parents=True,exist_ok=True)
    extraction=json.loads((raw/'report.json').read_text(encoding='utf-8'))
    if not extraction['summary']['plaintext_extraction_complete']:raise ValueError('Plaintext extraction is incomplete; not presenting a partial directory as complete.')
    packages=parse_packages(raw,extraction)
    buffers=json.loads((raw/'static-buffer-report.json').read_text(encoding='utf-8'))['buffers'] if args.reuse_buffers else scan_buffers(raw,extraction)
    library=export_mesh_library(raw,source,buffers)
    result={'map':args.map,'label':MAPS[args.map]['label'],'extraction':extraction['summary'],
            'package_summary':packages,'validated_mesh_buffers':len(buffers),'deduplicated_mesh_records':len(library['meshes']),
            'encrypted_payloads_read':False,'complete_game_level_restored':False}
    write_json(root/'analysis-report.json',result)
    print('MAP_ANALYSIS_DONE '+json.dumps({k:v for k,v in result.items() if k not in ('extraction','package_summary')},ensure_ascii=False),flush=True)


if __name__=='__main__':main()
