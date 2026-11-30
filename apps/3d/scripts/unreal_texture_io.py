"""Bounded plaintext UE cooked texture reader; never decrypts or invents mips."""
import hashlib
import re
import struct

import numpy as np
from PIL import Image
import texture2ddecoder


def record_path(raw,record):
    paths=list(raw.glob(f'record-{record:05}-*.bin'))
    if len(paths)!=1:raise ValueError('Missing or ambiguous plaintext texture record '+str(record))
    return paths[0]


def read_texture(raw,record):
    path=record_path(raw,record);data=path.read_bytes()
    matches=[]
    for possible in re.finditer(rb'PF_[A-Za-z0-9_]+\x00',data):
        if possible.start()<16:continue
        dims=struct.unpack_from('<4I',data,possible.start()-16)
        if 1<=dims[0]<=16384 and 1<=dims[1]<=16384 and 1<=(dims[2]&0x7fffffff)<=64 and dims[3]==len(possible.group()):matches.append(possible)
    if len(matches)!=1:raise ValueError('One texture platform-format marker required')
    match=matches[0];fmt=match.group()[:-1].decode('ascii')
    width,height,raw_slices,length=struct.unpack_from('<4I',data,match.start()-16)
    cubemap=bool(raw_slices&0x80000000);slices=raw_slices&0x7fffffff
    if not(1<=width<=16384 and 1<=height<=16384 and 1<=slices<=64 and length==len(match.group())):raise ValueError('Unsupported platform dimensions')
    first,count=struct.unpack_from('<2i',data,match.end())
    if count==0:raise ValueError('Native virtual texture tile-stream layout; original pages preserved, ordinary mip decoder is not applicable')
    if not(0<=first<16 and 1<=count<=16):raise ValueError('Unsupported mip chain')
    cursor=match.end()+8;mips=[]
    for number in range(count):
        cooked,flags,elements,disk_bytes,offset=struct.unpack_from('<4iq',data,cursor);cursor+=24
        if cooked!=1 or not 0<elements<=256*1024*1024 or disk_bytes!=elements:raise ValueError('Unsupported bulk header')
        payload=None
        if flags&0x40:
            payload=data[cursor:cursor+elements]
            if len(payload)!=elements:raise ValueError('Inline mip outside source record')
            cursor+=elements
        x,y,z=struct.unpack_from('<3i',data,cursor);cursor+=12
        if not(1<=x<=width and 1<=y<=height and z==(1 if cubemap else slices)):raise ValueError('Mip dimension mismatch')
        astc=re.fullmatch(r'PF_ASTC_(\d)x(\d)',fmt)
        if astc:
            bx,by=map(int,astc.groups());expected=((x+bx-1)//bx)*((y+by-1)//by)*16*slices
        elif fmt=='PF_ETC2_RGBA':expected=((x+3)//4)*((y+3)//4)*16*slices
        else:
            if fmt not in ('PF_G8','PF_G16','PF_B8G8R8A8'):raise ValueError('Unsupported texture format '+fmt)
            expected=x*y*slices*{'PF_G8':1,'PF_G16':2,'PF_B8G8R8A8':4}[fmt]
        if expected!=elements:raise ValueError('Mip byte count mismatch')
        if number:
            prev=mips[-1];regular=(max(1,prev['width']//2),max(1,prev['height']//2))
            compressed=(max(4,prev['width']//2),max(4,prev['height']//2))
            if (x,y) not in ((regular,compressed) if astc or fmt=='PF_ETC2_RGBA' else (regular,)):
                raise ValueError('Unexpected mip progression')
        mips.append({'width':x,'height':y,'slices':slices,'flags':flags,'bytes':elements,'offset':offset,'payload':payload})
    external=[m for m in mips if m['payload'] is None and not m['flags']&0x800]
    bulk_name=None;bulk_hash=None
    if external:
        bulk=record_path(raw,record-1);contents=bulk.read_bytes()
        if len(contents)!=sum(m['bytes'] for m in external):raise ValueError('Adjacent external bulk size mismatch')
        position=0
        for mip in external:mip['payload']=contents[position:position+mip['bytes']];position+=mip['bytes']
        bulk_name=bulk.name;bulk_hash=hashlib.sha256(contents).hexdigest()
    info={'record':record,'source':path.name,'source_sha256':hashlib.sha256(data).hexdigest(),'bulk_source':bulk_name,
          'bulk_sha256':bulk_hash,'format':fmt,'declared_size':[width,height],'slices':slices,'cubemap':cubemap,'first_mip':first,
          'unavailable_optional_mips':sum(m['payload'] is None for m in mips),
          'mips':[{k:v for k,v in m.items() if k!='payload'} for m in mips]}
    return mips,info


def decode_mip(mip,fmt):
    w,h,z=mip['width'],mip['height'],mip['slices'];payload=mip['payload']
    if payload is None:raise ValueError('Unavailable optional mip')
    if w*h*z>64*1024*1024:raise ValueError('Texture decode memory budget exceeded')
    if fmt in ('PF_G8','PF_G16'):
        return np.frombuffer(payload,np.uint8).reshape(z,h,w,1 if fmt=='PF_G8' else 2).copy()
    if fmt=='PF_B8G8R8A8':return np.frombuffer(payload,np.uint8).reshape(z,h,w,4)[...,[2,1,0,3]].copy()
    layers=[]
    for contents in np.frombuffer(payload,np.uint8).reshape(z,-1):
        if fmt=='PF_ETC2_RGBA':pixels=texture2ddecoder.decode_etc2a8(contents.tobytes(),w,h)
        elif fmt.startswith('PF_ASTC_'):
            bx,by=map(int,fmt[8:].split('x'));pixels=texture2ddecoder.decode_astc(contents.tobytes(),w,h,bx,by)
        else:raise ValueError('Unsupported decoder '+fmt)
        layers.append(np.array(Image.frombytes('RGBA',(w,h),pixels,'raw','BGRA')))
    return np.stack(layers)
