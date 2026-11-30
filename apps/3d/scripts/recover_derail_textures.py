"""Decode supported plaintext map textures and inspect numeric materials.

Decoded texture inventory is not the same as a verified material binding.
"""
import collections
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import time

import numpy as np
from PIL import Image

from extract_selected_maps import write_json
from inspect_cracked_atlas_parameters import walk
from recover_cracked_material_lookup import TaggedReader,numeric_parameters
from project_paths import RESOURCES
from unreal_texture_io import read_texture,decode_mip

ROOT=RESOURCES/'maps/derail';RAW=ROOT/'plain-main';OUT=ROOT/'material-data'
PARAMETER_LIMIT=4811


def parameters():
    materials=[];failures=[]
    for path in sorted(RAW.glob('record-*.bin')):
        record=int(path.name.split('-')[1])
        if PARAMETER_LIMIT is not None and record>=PARAMETER_LIMIT:continue
        if path.stat().st_size>4*1024*1024:continue
        data=path.read_bytes()
        if len(data)<29 or struct.unpack_from('<i',data,16)[0]!=4 or not -200000<struct.unpack_from('<i',data,25)[0]<0:continue
        initial=walk(data)
        array_kinds=collections.Counter(r['type_index'] for r in initial if r['extra'] in (8,16) and r['size']>=53)
        struct_kinds=collections.Counter(r['type_index'] for r in initial if r['extra']==24)
        if not array_kinds or not struct_kinds:continue
        ak=array_kinds.most_common(1)[0][0];sk=struct_kinds.most_common(1)[0][0];types={ak:8,sk:24}
        try:
            initial=walk(data,known=types);stop=initial[-1]['end'];none,number=struct.unpack_from('<ii',data,stop)
            if number or not 0<=none<10000:raise ValueError('No bounded property terminator')
            reader=TaggedReader(data,none,types,ak,sk,None,None);fields=reader.fields(0,stop+8)
            native=[];identities=[]
            for f in fields:
                v=f['value']
                if not isinstance(v,dict) or not v.get('items') or 'float32_values' not in v['items'][0]:continue
                vectors=[i['float32_values'] for i in v['items']];flat=[x for vector in vectors for x in vector]
                positive=[x for x in flat if x>0]
                native.append({'field':f['name_index'],'body':f['body'],'count':v['count'],'vectors':vectors})
                if len(positive)>4 and all(abs(x-(i+.1))<.002 for i,x in enumerate(positive)):
                    identities.append({'field':f['name_index'],'material_count':len(positive)})
            materials.append({'record':record,'source':path.name,'source_sha256':hashlib.sha256(data).hexdigest(),
                              'none_name_index':none,'array_kind':ak,'struct_kind':sk,'fields':fields,
                              'native_arrays':native,'identity_tables':identities,'numeric_parameters':numeric_parameters(fields)})
        except (ValueError,IndexError,AssertionError,struct.error) as error:failures.append({'record':record,'error':str(error)})
    write_json(OUT/'numeric-materials.json',{'materials':materials,'failures':failures,'name_table_decrypted':False})
    print('MATERIALS '+json.dumps({'parsed':len(materials),'failed':len(failures),
          'identity_candidates':[{'record':m['record'],'identity':m['identity_tables'],'arrays':[(a['count'],a['vectors'][:2]) for a in m['native_arrays'] if a['count']<=4]} for m in materials if m['identity_tables']]},ensure_ascii=False),flush=True)


def main():
    OUT.mkdir(exist_ok=True);(OUT/'textures').mkdir(exist_ok=True);(OUT/'packed-data').mkdir(exist_ok=True)
    parameters();textures=[];failures=[];started=time.monotonic();candidates=[]
    for path in sorted(RAW.glob('record-*.bin')):
        data=path.read_bytes()
        if re.search(rb'PF_[A-Za-z0-9_]+\x00',data):candidates.append(path)
    existing={}
    inventory=OUT/'texture-library.json'
    if inventory.exists():existing={t['record']:t for t in json.loads(inventory.read_text(encoding='utf-8'))['textures']}
    for number,path in enumerate(candidates):
        record=int(path.name.split('-')[1])
        old=existing.get(record)
        if old and all((OUT/p['path']).is_file() and hashlib.sha256((OUT/p['path']).read_bytes()).hexdigest()==p['file_sha256'] for p in old['images']):
            textures.append(old);continue
        try:
            mips,info=read_texture(RAW,record);mip=next(m for m in mips if m['payload'] is not None)
            pixels=decode_mip(mip,info['format']);images=[]
            for layer,array in enumerate(pixels):
                filename=f'record-{record:05}-slice-{layer:02}.png';destination=OUT/'textures'/filename
                if array.shape[-1]==1:image=Image.fromarray(array[...,0])
                elif array.shape[-1]==2:
                    packed=OUT/'packed-data'/f'record-{record:05}-slice-{layer:02}.npz'
                    np.savez_compressed(packed,packed=array)
                    rgba=np.zeros((*array.shape[:2],4),np.uint8);rgba[...,:2]=array;rgba[...,3]=255
                    image=Image.fromarray(rgba)
                else:image=Image.fromarray(array)
                image.save(destination)
                images.append({'path':str(destination.relative_to(OUT)),'layer':layer,'size':list(image.size),
                               'raw_decoded_sha256':hashlib.sha256(array.tobytes()).hexdigest(),
                               'file_sha256':hashlib.sha256(destination.read_bytes()).hexdigest(),
                               'rgba_mean':np.asarray(image.convert('RGBA')).mean(axis=(0,1)).round(2).tolist()})
            textures.append({**info,'decoded_size':[mip['width'],mip['height']],'decoded_channels':pixels.shape[-1],
                             'images':images,'highest_available_mip_only':True,'binding_verified':False})
        except (ValueError,AssertionError,StopIteration,KeyError,struct.error) as error:failures.append({'record':record,'error':str(error)})
        if (number+1)%100==0:
            write_json(inventory,{'textures':textures,'failures':failures,'complete':False})
            print(json.dumps({'decoded':len(textures),'processed':number+1,'total':len(candidates),'failures':len(failures),'seconds':round(time.monotonic()-started,1)}),flush=True)
    report={'textures':textures,'failures':failures,'complete':len(textures)+len(failures)==len(candidates),
            'candidate_count':len(candidates),'format_counts':dict(collections.Counter(t['format'] for t in textures)),
            'images':sum(len(t['images']) for t in textures),'unavailable_optional_mips':sum(t['unavailable_optional_mips'] for t in textures),
            'all_original_game_mips_available':False,'decoded_candidates_are_not_verified_bindings':True}
    write_json(inventory,report)
    print('TEXTURE_LIBRARY_DONE '+json.dumps({k:v for k,v in report.items() if k not in ('textures','failures')},ensure_ascii=False),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map',choices=('derail','fault','colosseum'),default='derail')
    args=parser.parse_args()
    ROOT=RESOURCES/'maps'/args.map;RAW=ROOT/'plain-main';OUT=ROOT/'material-data'
    if args.map!='derail':PARAMETER_LIMIT=None
    main()
