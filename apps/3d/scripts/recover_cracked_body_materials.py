"""Recover UV streams and bounded ASTC mip payloads from plaintext resources.

Texture record numbers remain anonymous until mapping is independently checked.
This never decrypts headers or changes the approved white model.
"""
import collections
import hashlib
import json
from pathlib import Path
import re
import struct

import numpy as np
from PIL import Image
import texture2ddecoder

BASE=Path(__file__).resolve().parents[1]
RAW=BASE/'resources'/'backup-20261109111225'/'plain-chunk82'
SCENE=BASE/'resources'/'exports-cracked-detailed-v2'
OUT=BASE/'resources'/'cracked-material-work'


def vertex_attributes(data,mesh):
    pos=mesh['vertex_offset']+mesh['vertex_count']*12
    general,special=struct.unpack_from('<BB',data,pos)
    channels,count,full,high,layout=struct.unpack_from('<iiiii',data,pos+2)
    assert count==mesh['vertex_count'] and channels==mesh['uv_channels']
    tangent_size,tangent_count=struct.unpack_from('<ii',data,pos+22)
    assert tangent_size==(16 if high else 8) and tangent_count==count
    tangent_offset=pos+30
    uv_header=tangent_offset+tangent_size*count
    uv_size,uv_count=struct.unpack_from('<ii',data,uv_header)
    assert uv_size==(8 if full else 4)
    assert uv_count in (count*channels,(count+channels%2)*channels)
    uv=np.frombuffer(data,dtype='<f4' if full else '<f2',count=count*channels*2,offset=uv_header+8).reshape(count,channels,2).astype(np.float32)
    finite=np.isfinite(uv).all(axis=0).all(axis=1)
    color_pos=uv_header+8+uv_size*uv_count
    color_flags=struct.unpack_from('<BB',data,color_pos)
    color_stride,color_count=struct.unpack_from('<ii',data,color_pos+2)
    colors=None
    if color_count and not color_flags[0]&2:
        stride,n=struct.unpack_from('<ii',data,color_pos+10)
        assert stride==4 and n==count
        colors=np.frombuffer(data,dtype=np.uint8,count=n*4,offset=color_pos+18).reshape(n,4).copy()
    return uv,colors,{'uv_offset':uv_header+8,'uv_element_size':uv_size,'uv_count':uv_count,
               'tangent_offset':tangent_offset,'tangent_element_size':tangent_size,'layout':layout,
               'vertex_color_count':color_count,
               'vertex_color_distinct':len(np.unique(colors,axis=0)) if colors is not None else 0,
               'vertex_color_examples':np.unique(colors,axis=0)[:20].tolist() if colors is not None else [],
               'finite_channels':finite.tolist(),
               'source_min':[uv[:,i].min(axis=0).tolist() if finite[i] else None for i in range(channels)],
               'source_max':[uv[:,i].max(axis=0).tolist() if finite[i] else None for i in range(channels)]}


def texture_mips(path):
    data=path.read_bytes()
    formats=list(re.finditer(rb'PF_ASTC_(\d)x(\d)\x00',data))
    assert len(formats)==1
    match=formats[0]
    width,height,slices,length=struct.unpack_from('<iiii',data,match.start()-16)
    assert 1<=width<=16384 and 1<=height<=16384 and slices==1 and length==len(match.group())
    blockx,blocky=int(match[1]),int(match[2])
    pos=match.end()
    first,count=struct.unpack_from('<ii',data,pos)
    pos+=8
    assert 0<=first<16 and 1<=count<=16
    mips=[]
    for index in range(count):
        cooked,flags,elements,disk_bytes,offset=struct.unpack_from('<iiiiq',data,pos)
        pos+=24
        assert cooked==1 and 0<elements<=128*1024*1024 and disk_bytes==elements
        inline=bool(flags&0x40)
        payload=data[pos:pos+elements] if inline else None
        if inline:
            assert len(payload)==elements
            pos+=elements
        x,y,z=struct.unpack_from('<iii',data,pos)
        pos+=12
        assert 1<=x<=width and 1<=y<=height and z==1
        assert elements==((x+blockx-1)//blockx)*((y+blocky-1)//blocky)*16
        if index:
            assert (x,y)==(max(1,mips[-1]['width']//2),max(1,mips[-1]['height']//2))
        mips.append({'width':x,'height':y,'flags':flags,'bytes':elements,'serialized_offset':offset,'inline':inline,'payload':payload})
    external=[m for m in mips if not m['inline'] and not m['flags']&0x800]
    previous=None
    if external:
        number=int(path.name.split('-')[1])
        candidates=list(RAW.glob(f'record-{number-1:05}-*.bin'))
        assert len(candidates)==1
        previous=candidates[0]
        bulk=previous.read_bytes()
        assert len(bulk)==sum(m['bytes'] for m in external),(path.name,len(bulk),sum(m['bytes'] for m in external))
        cursor=0
        for mip in external:
            mip['payload']=bulk[cursor:cursor+mip['bytes']]
            cursor+=mip['bytes']
        assert cursor==len(bulk)
    return mips,{'source':path.name,'bulk_source':previous.name if previous else None,
                 'format':match.group()[:-1].decode(),'width':width,'height':height,
                 'first_mip':first,'mip_count':count,'mips':[dict((k,v) for k,v in m.items() if k!='payload') for m in mips]},blockx,blocky


def main():
    (OUT/'uv').mkdir(parents=True,exist_ok=True)
    (OUT/'textures').mkdir(exist_ok=True)
    manifest=json.loads((SCENE/'assembly-manifest.json').read_text())
    meshes={m['id']:m for m in json.loads((SCENE/'mesh-manifest.json').read_text())['meshes']}
    ids=sorted({r['mesh_id'] for r in manifest['instances']})
    uv_report=[]
    for mesh_id in ids:
        mesh=meshes[mesh_id]
        data=(RAW/mesh['source']).read_bytes()
        uv,colors,info=vertex_attributes(data,mesh)
        assert np.isfinite(uv[:,0]).all(),mesh_id
        np.savez_compressed(OUT/'uv'/(mesh_id+'.npz'),uv=uv,colors=colors if colors is not None else np.empty((0,4),dtype=np.uint8))
        uv_report.append({'mesh_id':mesh_id,'channels':uv.shape[1],'vertices':len(uv),**info})
    inspection=json.loads((OUT/'source-inspection.json').read_text())
    textures=[]
    errors=[]
    for item in inspection['texture_records']:
        n=int(item['source'].split('-')[1])
        if not item['format'].startswith('PF_ASTC') or not any(lo<=n<=hi for lo,hi in ((500,743),(2364,2407),(2589,2620),(12949,13012),(13159,13236))):
            continue
        try:
            mips,info,bx,by=texture_mips(RAW/item['source'])
            mip=next(m for m in mips if m['payload'] is not None)
            decoded=texture2ddecoder.decode_astc(mip['payload'],mip['width'],mip['height'],bx,by)
            image=Image.frombytes('RGBA',(mip['width'],mip['height']),decoded,'raw','BGRA')
            destination=OUT/'textures'/(Path(item['source']).stem+'.png')
            image.save(destination)
            # Decoder output is not repainted, recolored or resampled.
            info.update({'png':str(destination.relative_to(OUT)),'decoded_size':list(image.size),
                         'unavailable_optional_mips':sum(m['payload'] is None for m in mips),
                         'rgba_sha256':hashlib.sha256(image.tobytes()).hexdigest(),
                         'rgba_mean':np.asarray(image).mean(axis=(0,1)).round(2).tolist()})
            textures.append(info)
        except (ValueError,AssertionError,struct.error) as error:
            errors.append({'source':item['source'],'error':str(error)})
    report={'uv_meshes':uv_report,'decoded_texture_candidates':textures,'texture_parse_errors':errors,
            'mapping_verified':False,'white_model_modified':False,
            'scope':'Raw UV and ASTC decoding only; anonymous texture candidates are not yet mapped to buildings.'}
    (OUT/'recovery-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps({'uv_meshes':len(uv_report),'uv_channels':dict(collections.Counter(r['channels'] for r in uv_report)),
                      'example_uv':[r for r in uv_report if any(s in r['mesh_id'] for s in ('00969','01098','01163'))],
                      'textures':[{'source':r['source'],'size':r['decoded_size'],'unavailable_optional_mips':r['unavailable_optional_mips']} for r in textures],
                      'errors':errors},indent=2))


if __name__=='__main__':
    main()
