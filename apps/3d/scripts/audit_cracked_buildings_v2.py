"""Geometric cross-check of every newly placed building volume against HLOD."""
import json
from pathlib import Path
import sys

import numpy as np
from mathutils.bvhtree import BVHTree
from mathutils import Vector

BASE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(Path(__file__).resolve().parent))
from build_resource_white_models import BY_ID, ASSOCIATIONS, ROOT as OLD
OUT=BASE/'resources'/'exports-cracked-detailed-v2'


def main():
    manifest=json.loads((OUT/'assembly-manifest.json').read_text(encoding='utf-8'))
    meshes={m['id']:m for m in json.loads((OUT/'mesh-manifest.json').read_text())['meshes']}
    vs,fs,offset=[],[],0
    for k,a in ASSOCIATIONS.items():
        if a['group'] not in ('/Game/Maps/BuildMaps/Cracked','/Game/Maps/BuildMaps/Cracked_Warehouse'):
            continue
        data=np.load(OLD/BY_ID[k]['geometry'])
        vs.append(data['vertices'])
        fs.append(data['faces']+offset)
        offset+=len(data['vertices'])
    bvh=BVHTree.FromPolygons(np.concatenate(vs).tolist(),np.concatenate(fs).tolist(),all_triangles=True)
    records=[]
    for item in manifest['instances']:
        if item['category'] not in ('named_building','merged_building'):
            continue
        data=np.load(OUT/meshes[item['mesh_id']]['geometry'])
        matrix=np.array(item['matrix_blender'])
        points=data['vertices']@matrix[:3,:3].T+matrix[:3,3]
        distances=np.array([bvh.find_nearest(Vector(p))[3] for p in points])
        records.append({'id':item['id'],'asset':item['asset'],'mesh':item['mesh_id'],'category':item['category'],
                        'sublevel':item['sublevel'],'surface_distance_m_q0_q10_q50_q90_q100':np.quantile(distances,[0,.1,.5,.9,1]).tolist(),
                        'fraction_within_50cm':float(np.mean(distances<.5))})
    result={'buildings_checked':len(records),'records':records,
            'note':'HLOD omits fine protrusions and some small buildings. Distances are an association cross-check, not a gameplay accuracy metric.'}
    (OUT/'building-surface-audit.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print('New merged buildings:',flush=True)
    for r in records:
        if r['category']=='merged_building':
            print(r['id'],r['mesh'],np.round(r['surface_distance_m_q0_q10_q50_q90_q100'],3).tolist(),flush=True)
    print('Median distance >2m:',[(r['id'],r['asset'].rsplit('/',1)[-1],r['surface_distance_m_q0_q10_q50_q90_q100'])
                                 for r in records if r['surface_distance_m_q0_q10_q50_q90_q100'][2]>2],flush=True)


if __name__=='__main__':
    main()
