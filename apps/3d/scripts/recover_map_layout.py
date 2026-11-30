"""Associate HLOD buffers using source groups, order and cell/transform checks.

No encrypted index is opened. Candidate names are inferred and are explicitly
not represented as names recovered from a decrypted directory.
"""
import argparse
import collections
import json
import re

import numpy as np

from extract_selected_maps import MAPS,write_json
from project_paths import RESOURCES
from inspect_cracked_detail import blender_matrix


def world_path(package):
    world=next((e['name'] for e in package['exports'] if e['class']=='/Script/Engine.World'),None)
    candidates=[n for n in package['names'] if n.startswith('/Game/Maps/') and world and n.endswith('/'+world)]
    if len(candidates)==1:return candidates[0]
    # Truncated numeric-FName paths are not lexical anchors. In particular,
    # ..._5 must not stand in for the actual ..._5_-10 package in the sort audit.
    return None


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--map',required=True,choices=tuple(MAPS));args=parser.parse_args()
    root=RESOURCES/'maps'/args.map;source=root/'source-data';raw=root/'plain-main'
    metadata=json.loads((raw/'package-metadata.json').read_text(encoding='utf-8'))
    manifest=json.loads((source/'mesh-manifest.json').read_text(encoding='utf-8'))
    packages=metadata['packages'];meshes=manifest['meshes'];anchors=[];levels=[]
    for package in packages:
        path=world_path(package)
        if path:anchors.append((package['record'],path))
        world=next((e['name'] for e in package['exports'] if e['class']=='/Script/Engine.World'),None)
        if path and world and re.fullmatch(r'HLOD\d+_-?\d+_-?\d+',world):levels.append((package,path))
    anchors.sort();order_violations=[(a,b) for a,b in zip(anchors,anchors[1:]) if a[1].lower()>b[1].lower()]
    groups=collections.defaultdict(list)
    for package,path in levels:groups[path.split('/Runtime/HLOD/')[0]].append((package,path))
    accepted=[];rejected=[];summaries=[]
    for group,items in sorted(groups.items()):
        references=sorted({p['value'].split('.')[0] for package,_ in items for e in package['exports'] for p in e.get('properties',[])
                           if p['name']=='StaticMesh' and p.get('value','').startswith(group+'/Runtime/HLOD/MergedAssets/')},key=str.lower)
        end=max(package['record'] for package,_ in items)
        next_anchor=next((record for record,path in anchors if record>end),None)
        candidates=sorted([m for m in meshes if end<m['source_record']<(next_anchor if next_anchor is not None else 10**9)],key=lambda m:m['source_record'])
        summary={'group':group,'hlod_level_count':len(items),'unique_mesh_references':len(references),
                 'candidate_buffers':len(candidates),'source_record_span':[end,next_anchor],
                 'count_matches':len(references)==len(candidates),'lexical_world_order_checked':not order_violations}
        summaries.append(summary)
        if len(references)!=len(candidates) or order_violations:
            rejected.append({**summary,'reason':'Not a uniquely bounded, count-matched source group; no automatic placement.'});continue
        for reference,info in zip(references,candidates):
            matching=[]
            for package,path in items:
                for number,export in enumerate(package['exports'],1):
                    props={p['name']:p.get('value') for p in export.get('properties',[])}
                    if props.get('StaticMesh','').split('.')[0]!=reference:continue
                    try:matrix=blender_matrix(package,number)
                    except ValueError:continue
                    matching.append({'package_record':package['record'],'export_index':number,'path':path,'matrix':matrix})
            unique={tuple(np.round(p['matrix'],6).ravel()) for p in matching}
            if not matching or len(unique)!=1:
                rejected.append({'reference':reference,'mesh_id':info['id'],'reason':'Missing or conflicting serialized HLOD component transforms.'});continue
            matrix=matching[0]['matrix'];low=np.array(info['bounds_min_m']);high=np.array(info['bounds_max_m'])
            corners=np.array([[x,y,z] for x in [low[0],high[0]] for y in [low[1],high[1]] for z in [low[2],high[2]]])
            placed=corners@matrix[:3,:3].T+matrix[:3,3];centre=(placed.min(axis=0)+placed.max(axis=0))/2
            cell=re.search(r'_X(-?\d+)_Y(-?\d+)_',reference)
            error=None
            if cell:
                expected=np.array([int(cell[1])*128+64,-int(cell[2])*128-64])
                error=float(np.max(np.abs(centre[:2]-expected)))
            # Match the previously observed UE HLOD 128m cell convention. Do not
            # silently switch to a guessed cell size to force the audit to pass.
            if error is None or error>=128:
                rejected.append({'reference':reference,'mesh_id':info['id'],'cell_error_m':error,
                                 'reason':'Candidate fails the source cell-coordinate cross-check.'});continue
            accepted.append({'id':info['id'],'source':info['source'],'geometry':info['geometry'],'candidate_asset_path':reference,
                             'group':group,'matrix_blender':matrix.tolist(),'package_record':matching[0]['package_record'],
                             'component_export_index':matching[0]['export_index'],'grid_cell_max_centre_error_m':error,
                             'name_from_decrypted_index':False,'evidence':'Count/order-bounded HLOD reference group, native buffer and serialized transform, checked against source cell coordinates.'})
    expected='/Game/Maps/BuildMaps/'+MAPS[args.map]['world']
    main_items=[a for a in accepted if a['group'].lower()==expected.lower()]
    report={'map':args.map,'main_group':expected,'world_path_anchors':len(anchors),'world_order_violations':len(order_violations),
            'group_summaries':summaries,'associations':accepted,'main_map_hlod_objects':len(main_items),
            'mode_variants_isolated':True,'rejected':rejected,'directory_decrypted':False,'full_level_recovered':False}
    write_json(source/'hlod-layout.json',report)
    print(json.dumps({k:v for k,v in report.items() if k not in ('associations','rejected')},ensure_ascii=False,indent=2),flush=True)


if __name__=='__main__':main()
