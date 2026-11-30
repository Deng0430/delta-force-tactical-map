"""Cross-check candidate vertex material IDs against triangles/LOD sections."""
import collections
import json
from pathlib import Path
import re
import struct

import numpy as np

BASE=Path(__file__).resolve().parents[1]
SCENE=BASE/'resources'/'exports-cracked-detailed-v2'
WORK=BASE/'resources'/'cracked-material-work'
RAW=BASE/'resources'/'backup-20261109111225'/'plain-chunk82'


def section_candidates(data,vertices,triangles):
    result=[]
    # FirstIndex=0 followed by NumTriangles of the complete chosen LOD gives a
    # bounded anchor for the common one-section GeneBatch form.
    for m in re.finditer(re.escape(struct.pack('<ii',0,triangles)),data):
        start=m.start()-4
        if start<4 or start+28>len(data):
            continue
        count,material,first,n,low,high,collision,shadow=struct.unpack_from('<8i',data,start-4)
        if count==1 and 0<=material<512 and first==0 and n==triangles and 0<=low<=high<vertices and collision in (0,1) and shadow in (0,1):
            result.append({'count_offset':start-4,'section_count':count,'material_slot_index':material,
                           'first_index':first,'triangles':n,'min_vertex':low,'max_vertex':high})
    return result


def main():
    manifest=json.loads((SCENE/'assembly-manifest.json').read_text())
    meshes={m['id']:m for m in json.loads((SCENE/'mesh-manifest.json').read_text())['meshes']}
    assets=collections.defaultdict(list)
    for item in manifest['instances']:
        assets[item['mesh_id']].append(item)
    rows=[]
    for mesh_id,items in assets.items():
        mesh=meshes[mesh_id]
        uv=np.load(WORK/'uv'/(mesh_id+'.npz'))
        colors=uv['colors']
        geometry=np.load(SCENE/mesh['geometry'])
        alpha=colors[:,3] if len(colors) else None
        row={'mesh_id':mesh_id,'source_layout':mesh['vertex_layout_field'],'asset':items[0]['asset'],
             'category':items[0]['category'],'instances':len(items),'alpha_present':alpha is not None}
        if alpha is not None:
            values=alpha[geometry['faces']]
            row.update({'candidate_ids':np.unique(alpha).astype(int).tolist(),
                        'triangle_constant_id_fraction':float(np.mean(np.all(values==values[:,:1],axis=1))),
                        'nonwhite_rgb_vertex_fraction':float(np.mean(np.any(colors[:,:3]<250,axis=1)))})
        association=manifest['associations'][items[0]['asset']]
        sections=[]
        for n in range(association['source_header_record']+1,association['source_group_end']):
            files=list(RAW.glob(f'record-{n:05}-*.bin'))
            if len(files)==1:
                found=section_candidates(files[0].read_bytes(),mesh['vertex_count'],mesh['triangle_count'])
                sections.extend([{'record':n,**s} for s in found])
        row['one_section_structural_candidates']=sections
        rows.append(row)
    buildings=[r for r in rows if r['category'] in ('named_building','merged_building')]
    result={'mesh_records':rows,'original_material_lookup_recovered':False,
            'candidate_material_id_field':'Vertex-color alpha byte; hypothesis supported by triangle constancy and LOD slot structure, not an official schema.',
            'base_geometry_modified':False}
    (WORK/'material-index-audit.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps({'unique_meshes':len(rows),'building_meshes':len(buildings),
                      'building_meshes_with_alpha':sum(r['alpha_present'] for r in buildings),
                      'building_meshes_constant_per_triangle':sum(r.get('triangle_constant_id_fraction')==1 for r in buildings),
                      'building_meshes_with_section_candidate':sum(bool(r['one_section_structural_candidates']) for r in buildings),
                      'building_alpha_values':sorted({v for r in buildings for v in r.get('candidate_ids',[])}),
                      'examples':[r for r in buildings if any(s in r['mesh_id'] for s in ('00969','01098','01163'))]},indent=2))


if __name__=='__main__':
    main()
