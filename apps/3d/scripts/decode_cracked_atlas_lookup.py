"""Recover source-driven GeneBatch atlas rectangles; no hand-picked wall tiles.

The table identity comes from record 791's tagged numeric data. Asset display
names remain unavailable: association is cross-checked, not a decrypted index.
"""
import json
from pathlib import Path
import math
import hashlib
import struct

import numpy as np
from PIL import Image

BASE=Path(__file__).resolve().parents[1]
WORK=BASE/'resources'/'cracked-material-work'
OUT=BASE/'resources'/'exports-cracked-source-materials'
SCENE=BASE/'resources'/'exports-cracked-detailed-v2'


def flatten_vectors(value):
    return [x for item in value['items'] for x in item['float32_values']]


def decode_rectangle(value):
    packed=math.floor(value)
    assert .05<value-packed<.15 and 0<=packed<32768,value
    size=(packed&31)+1
    x=(packed>>10)&31
    y=(packed>>5)&31
    assert size in (1,2,4,8,16,32),(value,size)
    assert x+size<=32 and y+size<=32,(value,x,y,size)
    assert x%size==0 and y%size==0,(value,x,y,size)
    return {'packed_float':value,'packed_integer':packed,'grid':[x,y,size,size],
            'uv_top_left':[x/32,y/32,size/32,size/32]}


GROUP_DEFINITIONS=(
    {'id':'main','record':791,'count':78,'asset_prefix':'/Game/Maps/BuildMaps/Cracked/Batch/POI/Cracked/Bake/Mesh/',
     'atlases':('record-00660-025558754.png','record-00681-029001805.png')},
    {'id':'aux','record':2392,'count':62,'asset_prefix':'/Game/Maps/BuildMaps/Cracked/Batch/Theme/POI-Cracked-Aux/Bake/Mesh/',
     'atlases':('record-02370-064034521.png','record-02382-065571659.png')},
    {'id':'warehouse','record':12979,'count':42,'asset_prefix':'/Game/Maps/BuildMaps/Cracked_Warehouse/Batch/Bake/Mesh/',
     'atlases':('record-12954-127180444.png','record-12963-128474058.png')},
)


def is_native_array(value):
    return isinstance(value,dict) and value.get('items') and 'float32_values' in value['items'][0]


def recover_group(data,definition):
    material=next(m for m in data['materials'] if m['source'].startswith(f"record-{definition['record']:05}-"))
    raw_directory=BASE/'resources'/'backup-20261109111225'/'plain-chunk82'
    source_bytes=(raw_directory/material['source']).read_bytes()
    native=[r for r in material['fields'] if is_native_array(r['value'])]
    identities=[]
    for row in native:
        flat=flatten_vectors(row['value'])
        positive=[v for v in flat if v>0]
        if len(positive)==definition['count'] and all(abs(v-(i+.1))<.002 for i,v in enumerate(positive)):
            identities.append(row)
    assert len(identities)==1
    ids=list(range(definition['count']))
    sizes_candidates=[r for r in native if r['value']['count']==4 and r['value']['items'][0]['float32_values'][:2]==[4096,4096]]
    assert len(sizes_candidates)==1
    sizes=[item['float32_values'] for item in sizes_candidates[0]['value']['items']]
    assert sizes[:2]==[[4096.,4096.,0.,0.],[4096.,4096.,0.,0.]]
    parameter_arrays=[]
    for row in material['fields']:
        value=row['value']
        if not isinstance(value,dict) or not value.get('items') or not all('fields' in item for item in value['items']):
            continue
        if all(any(is_native_array(f['value']) and len(flatten_vectors(f['value']))==math.ceil(len(ids)/4)*4 for f in item['fields']) for item in value['items']):
            parameter_arrays.append(row)
    assert len(parameter_arrays)==1 and parameter_arrays[0]['value']['count']==2
    slots=[]
    for item in parameter_arrays[0]['value']['items']:
        parameter=next(f for f in item['fields'] if isinstance(f['value'],dict) and f['value'].get('items'))
        values=flatten_vectors(parameter['value'])
        assert len(values)==math.ceil(len(ids)/4)*4 and all(v==0 for v in values[len(ids):])
        rectangles=[]
        for i,v in enumerate(values[:len(ids)]):
            offset=parameter['body']+53+i*4
            assert struct.unpack_from('<f',source_bytes,offset)[0]==v
            rectangles.append({**decode_rectangle(v),'packed_float_source_offset':offset})
        areas=np.zeros((32,32),dtype=np.uint16)
        for r in rectangles:
            x,y,w,h=r['grid']
            areas[y:y+h,x:x+w]+=1
        slots.append({'ordinal':item['ordinal'],'rectangles':rectangles,'overlapping_grid_cells':int((areas>1).sum()),
                      'covered_grid_cells':int((areas>0).sum()),'unique_rectangles':len({tuple(r['grid']) for r in rectangles})})
    assert len(slots)==2
    # Atlas-role association uses declared dimensions, the bounded atlas group,
    # corresponding colour/normal content and representative rendered surfaces.
    sources={i:WORK/'textures'/name for i,name in enumerate(definition['atlases'])}
    textures=[]
    (OUT/'textures').mkdir(parents=True,exist_ok=True)
    for slot in slots:
        image=Image.open(sources[slot['ordinal']]).convert('RGBA')
        width,height=image.size
        assert (width,height)==(2048,2048)
        for index,r in enumerate(slot['rectangles']):
            x,y,w,h=r['grid']
            box=(x*width//32,y*height//32,(x+w)*width//32,(y+h)*height//32)
            tile=image.crop(box)
            kind='basecolor' if slot['ordinal']==0 else 'normal_candidate'
            prefix='' if definition['id']=='main' else definition['id']+'-'
            target=OUT/'textures'/f'{prefix}{kind}-{index:03}.png'
            tile.save(target)
            textures.append({'group':definition['id'],'material_id':index,'slot':slot['ordinal'],'path':str(target.relative_to(OUT)),
                             'source_atlas':sources[slot['ordinal']].name,'pixel_rectangle':box,'size':tile.size})
    return {'group':definition['id'],'asset_prefix':definition['asset_prefix'],
            'source_parameter_record':material['source'],'source_parameter_sha256':hashlib.sha256(source_bytes).hexdigest(),'material_ids':ids,'atlas_grid':32,
            'packed_rect_formula':'size=(floor(value)&31)+1; x=(floor(value)>>10)&31; y=(floor(value)>>5)&31',
            'slots':slots,'textures':textures}


def main():
    data=json.loads((WORK/'material-instances-numeric-parameters.json').read_text())
    groups=[recover_group(data,definition) for definition in GROUP_DEFINITIONS]
    result={'groups':groups,'textures':[r for g in groups for r in g['textures']],
            'source_uv_channel':0,'material_id_source':'Vertex colour alpha byte, constant across every triangle of eligible meshes',
            'association_status':'Source-derived table and rectangles; atlas role/path association cross-checked, not a decrypted directory',
            'original_shader_fully_recreated':False}
    (OUT/'source-material-lookup.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps({'groups':[{'group':g['group'],'material_count':len(g['material_ids']),
                                 'slots':[{k:v for k,v in s.items() if k!='rectangles'} for s in g['slots']]} for g in groups]},indent=2))


if __name__=='__main__':
    main()
