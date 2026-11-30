"""Recover H0 atlas tiles with source alpha IDs and numeric rectangle tables.

Atlas associations are bounded cross-checked candidates, not decrypted names.
All original packed channels are retained alongside derived normal previews.
"""
import hashlib
import argparse
import json
import math
import re
from pathlib import Path

import numpy as np
from PIL import Image

from decode_cracked_atlas_lookup import decode_rectangle,flatten_vectors,is_native_array
from extract_selected_maps import write_json
from project_paths import RESOURCES

ROOT=RESOURCES/'maps/derail';WORK=ROOT/'material-data';OUT=WORK/'atlas-tiles'
GROUPS=[('Derail_Other',1358,1289,1304),('S1',1716,1616,1641),('S2',2251,2143,2168),
        ('S3',2775,2677,2706),('S4',3674,3589,3614),('S5',4530,4441,4463)]


def main():
    OUT.mkdir(exist_ok=True)
    numeric=json.loads((WORK/'numeric-materials.json').read_text(encoding='utf-8'))['materials']
    library_path=WORK/'texture-library-hd.json'
    if not library_path.exists():library_path=WORK/'texture-library.json'
    library=json.loads(library_path.read_text(encoding='utf-8'))
    textures={t['record']:t for t in library['textures']};groups=[]
    detail=json.loads((ROOT/'detail-data/assembly-manifest.json').read_text(encoding='utf-8'))
    for name,record,base_record,normal_record in GROUPS:
        material=next(m for m in numeric if m['record']==record)
        count=material['identity_tables'][0]['material_count'];identity=[a for a in material['native_arrays'] if a['field']==material['identity_tables'][0]['field']][0]
        ids=[v for row in identity['vectors'] for v in row if v>0]
        if len(ids)!=count or any(abs(v-i-.1)>.002 for i,v in enumerate(ids)):raise ValueError('Material ID table mismatch')
        slots=[]
        for field in material['fields']:
            value=field['value']
            if not isinstance(value,dict) or not value.get('items') or not all('fields' in i for i in value['items']):continue
            candidate=[]
            for item in value['items']:
                arrays=[f for f in item['fields'] if is_native_array(f['value']) and len(flatten_vectors(f['value']))==math.ceil(count/4)*4]
                if len(arrays)!=1:break
                values=flatten_vectors(arrays[0]['value'])
                candidate.append([decode_rectangle(v) for v in values[:count]])
            if len(candidate)>=2:slots.append(candidate)
        if len(slots)!=1:raise ValueError('Unclear two-slot atlas rectangle table')
        rectangles=slots[0];images=[Image.open(WORK/textures[r]['images'][0]['path']).convert('RGBA') for r in (base_record,normal_record)]
        size_array=next(a for a in material['native_arrays'] if a['count']==4 and a['vectors'][0][0]>=512 and a['vectors'][0][0]==a['vectors'][0][1])
        for index,source_record in enumerate((base_record,normal_record)):
            if textures[source_record]['declared_size']!=list(map(int,size_array['vectors'][index][:2])):raise ValueError('Atlas dimensions disagree with source parameters')
        rows=[]
        for ident in range(count):
            row={'material_id':ident,'source_rectangles':[rectangles[slot][ident] for slot in range(2)]}
            for slot,kind in enumerate(('basecolor','packed-normal-data')):
                x,y,w,h=rectangles[slot][ident]['grid'];image=images[slot]
                box=[x*image.width//32,y*image.height//32,(x+w)*image.width//32,(y+h)*image.height//32]
                cropped=image.crop(box);path=OUT/f'{name}-{kind}-{ident:03}.png';cropped.save(path)
                row[kind]={'path':str(path.relative_to(WORK)),'source_record':(base_record,normal_record)[slot],
                           'source_image':textures[(base_record,normal_record)[slot]]['images'][0]['path'],
                           'pixel_rectangle':box,'size':list(cropped.size),'rgba_sha256':hashlib.sha256(cropped.tobytes()).hexdigest()}
                if slot==1:
                    data=np.asarray(cropped);xy=data[...,:2].astype(np.float32)/127.5-1
                    # DirectX RG tangent normal -> explicit OpenGL XYZ preview.
                    z=np.sqrt(np.maximum(0,1-np.sum(xy*xy,axis=-1)));normal=np.dstack((xy[...,0],-xy[...,1],z))
                    normal/=np.maximum(np.linalg.norm(normal,axis=-1,keepdims=True),1e-6)
                    encoded=np.clip(np.rint((normal*.5+.5)*255),0,255).astype(np.uint8)
                    target=OUT/f'{name}-normal-opengl-{ident:03}.png';Image.fromarray(encoded).save(target)
                    row['normal-opengl']={'path':str(target.relative_to(WORK)),
                          'interpretation':'RG treated as tangent normal XY, Z reconstructed, green inverted; packed B/A remain preserved, not claimed as a fully recovered shader.'}
            rows.append(row)
        used=[]
        for asset,a in detail['associations'].items():
            if a['group']!=name or not a['highest_batch_level'] or a['category']=='rocks_and_nature':continue
            if ROOT.name!='derail' and not re.fullmatch(r'SM_BatchH0_[0-9a-fA-F]{32}',asset.rsplit('/',1)[-1]):continue
            info=detail['mesh_definitions'][a['mesh_id']];data=np.load(ROOT/'detail-data'/info['attributes'],allow_pickle=False)
            if len(data['colours']):used.extend(data['colours'][:,3][data['colours'][:,3]<255].tolist())
        # Custom named materials may carry unrelated alpha data. Only the
        # standard hashed H0 batches establish the stage-local ID range.
        if used and max(used)>=count:raise ValueError('Atlas ID range incompatible with source H0 geometry')
        groups.append({'group':name,'parameter_record':record,'parameter_sha256':material['source_sha256'],
                       'material_count':count,'base_atlas_record':base_record,'normal_atlas_record':normal_record,
                       'rows':rows,'source_id_range_checked':True,'direct_name_index_decrypted':False,
                       'binding_scope':'Source vertex alpha IDs, stage-local numeric ID/rectangle table and bounded atlas group; not direct decrypted material names.'})
    write_json(WORK/'h0-material-lookup.json',{'groups':groups,'full_shader_restored':False,
               'unresolved_categories':['rocks/nature custom shaders','unverified transparency','virtual texture runtime compositing'],
               'all_packed_source_channels_preserved':True})
    print('H0_ATLASES_DONE '+json.dumps([{'group':g['group'],'materials':g['material_count']} for g in groups]),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map',choices=('derail','fault','colosseum'),default='derail')
    args=parser.parse_args();ROOT=RESOURCES/'maps'/args.map;WORK=ROOT/'material-data';OUT=WORK/'atlas-tiles'
    if args.map=='fault':GROUPS=[('Fault_S1',4466,4303,4327),('Fault_S2',7513,7395,7418)]
    if args.map=='colosseum':GROUPS=[('Colosseum_S1',1231,1185,1194),('Colosseum_Generic',8475,8458,8469)]
    main()
