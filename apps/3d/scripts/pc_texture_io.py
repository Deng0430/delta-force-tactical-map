"""Bounded PC UE4 ordinary/virtual texture recovery from named source files.

Virtual texture layout cross-checked with CUE4Parse's UE4
FVirtualTextureBuiltData/FVirtualTextureDataChunk documentation. Only validated
source payloads are stitched; missing tiles are errors, never artificial fill.
"""
import math
import re
import struct
import zlib

import numpy as np
from PIL import Image
import texture2ddecoder

from extract_pc_trench import OUT, source_path
from prepare_pc_trench import checked_bytes


def expected_size(fmt,w,h,z=1):
    blocks={'PF_DXT1':8,'PF_DXT3':16,'PF_DXT5':16,'PF_BC4':8,'PF_BC5':16,'PF_BC6H':16,'PF_BC7':16}
    if fmt in blocks:
        return ((w+3)//4)*((h+3)//4)*blocks[fmt]*z
    return w*h*z*{'PF_G8':1,'PF_G16':2,'PF_B8G8R8A8':4,'PF_R8G8B8A8':4,'PF_A8':1}[fmt]


def pixels(payload,fmt,w,h,z=1):
    if len(payload)!=expected_size(fmt,w,h,z):
        raise ValueError('Texture GPU payload size mismatch')
    if fmt in ('PF_G8','PF_A8'):
        image=np.frombuffer(payload,'u1').reshape(z,h,w,1)
        return np.concatenate([np.repeat(image,3,axis=-1),np.full_like(image,255)],axis=-1)
    if fmt=='PF_G16':
        grey=(np.frombuffer(payload,'<u2').reshape(z,h,w,1)>>8).astype('u1')
        return np.concatenate([np.repeat(grey,3,axis=-1),np.full_like(grey,255)],axis=-1)
    if fmt in ('PF_B8G8R8A8','PF_R8G8B8A8'):
        image=np.frombuffer(payload,'u1').reshape(z,h,w,4)
        return image[...,[2,1,0,3]].copy() if fmt=='PF_B8G8R8A8' else image.copy()
    decoder={'PF_DXT1':texture2ddecoder.decode_bc1,'PF_DXT5':texture2ddecoder.decode_bc3,
             'PF_BC4':texture2ddecoder.decode_bc4,'PF_BC5':texture2ddecoder.decode_bc5,
             'PF_BC6H':texture2ddecoder.decode_bc6,'PF_BC7':texture2ddecoder.decode_bc7}.get(fmt)
    if decoder is None:
        raise ValueError('Unsupported PC texture format '+fmt)
    stride=len(payload)//z
    return np.stack([np.array(Image.frombytes('RGBA',(w,h),decoder(payload[i*stride:(i+1)*stride],w,h),'raw','BGRA')) for i in range(z)])


class Reader:
    def __init__(self,asset,manifest):
        self.asset=asset.split('.')[0]
        self.manifest=manifest
        self.virtual_path=source_path(asset)
        self.header=manifest[(self.virtual_path+'.uasset').casefold()]
        self.info=manifest[(self.virtual_path+'.uexp').casefold()]
        self.data=checked_bytes(OUT,self.info)
        self.pos=0
        self.externals={}
        self.bulk_checks=[]
        self.bulk_start=self.header['bytes']+len(self.data)-4

    def read(self,fmt):
        size=struct.calcsize('<'+fmt)
        if self.pos+size>len(self.data):raise ValueError('Texture metadata exceeds source')
        out=struct.unpack_from('<'+fmt,self.data,self.pos)
        self.pos+=size
        return out[0] if len(out)==1 else out

    def array(self):
        n=self.read('i')
        if not 0<=n<=2_000_000:raise ValueError('Unbounded VT table')
        start=self.pos;self.pos+=n*4
        if self.pos>len(self.data):raise ValueError('VT table exceeds source')
        return np.frombuffer(self.data,'<u4',n,start).copy()

    def string(self):
        size=self.read('i')
        if not 1<=size<=128 or self.pos+size>len(self.data):raise ValueError('Invalid texture format string')
        raw=self.data[self.pos:self.pos+size];self.pos+=size
        if raw[-1]:raise ValueError('Unterminated texture format')
        return raw[:-1].decode('ascii')

    def bulk(self):
        at=self.pos
        flags=self.read('I')
        count,size=self.read('qq' if flags&0x2000 else 'ii')
        offset=self.read('q')
        if flags&0x8000:self.read('H')
        if flags&0x4000:
            self.read('I');self.read('q' if flags&0x2000 else 'I');self.read('q')
        if count!=size or not 0<=size<=512*1024**2 or flags&0x12:
            raise ValueError('Unsupported/oversized compressed bulk envelope')
        if flags&0x40:
            start=self.pos;self.pos+=size
            if self.pos>len(self.data):raise ValueError('Inline texture data exceeds source')
            payload=self.data[start:self.pos];source=self.info['file']
        else:
            suffix='.uptnl' if flags&0x800 else '.ubulk'
            info=self.manifest.get((self.virtual_path+suffix).casefold())
            if info is None:
                raise ValueError('Missing named external texture payload '+suffix)
            if suffix not in self.externals:self.externals[suffix]=checked_bytes(OUT,info)
            contents=self.externals[suffix]
            start=offset+(0 if flags&0x10000 else self.bulk_start)
            if not 0<=start<=len(contents)-size:
                raise ValueError('External texture range does not agree with package bulk start')
            payload=contents[start:start+size];source=info['file']
        self.bulk_checks.append(dict(header_offset=at,source=source,offset=start,bytes=size,flags=flags))
        return payload

    def platform(self):
        matches=[]
        for m in re.finditer(rb'PF_[A-Za-z0-9_]+\x00',self.data):
            if m.start()<16:continue
            w,h,z,n=struct.unpack_from('<4I',self.data,m.start()-16)
            if 1<=w<=16384 and 1<=h<=16384 and 1<=(z&0x1fffffff)<=64 and n==len(m.group()):matches.append((m,w,h,z))
        if len(matches)!=1:raise ValueError('Expected one validated texture platform header')
        m,w,h,z=matches[0]
        fmt=m.group()[:-1].decode('ascii');self.pos=m.end()
        if z&0x40000000:self.read('II')
        first,count=self.read('ii')
        if not 0<=first<16 or not 0<=count<=16:raise ValueError('Invalid ordinary texture mip count')
        return fmt,w,h,z&0x1fffffff,first,count

    def decode(self,maximum=1024):
        fmt,w,h,z,first,count=self.platform()
        mips=[]
        for i in range(count):
            if self.read('i')!=1:raise ValueError('Non-cooked texture mip')
            payload=self.bulk();x,y,layers=self.read('iii')
            if not 1<=x<=w or not 1<=y<=h or layers not in (1,z):raise ValueError('Mip dimensions disagree')
            if len(payload)!=expected_size(fmt,x,y,z):raise ValueError('Mip payload disagrees with pixel format')
            mips.append(dict(width=x,height=y,slices=z,payload=payload))
        virtual=self.read('i')
        self.ordinary_mips=mips
        if virtual not in (0,1):raise ValueError('Invalid virtual texture flag')
        if virtual:
            image,meta=self.virtual(maximum)
        else:
            if not mips:raise ValueError('No ordinary or virtual texture data')
            best=next((m for m in mips if max(m['width'],m['height'])<=maximum),mips[-1])
            image=pixels(best['payload'],fmt,best['width'],best['height'],best['slices'])
            meta=dict(layout='ordinary_source_mip',source_mips=count,chosen_dimensions=[best['width'],best['height']],all_tiles_present=True)
        return image,dict(asset=self.asset,format=fmt,declared_dimensions=[w,h],slices=z,first_mip=first,
                          source_sha256=self.info['sha256'],bulk_span_checks=self.bulk_checks,**meta)

    def virtual(self,maximum):
        if self.read('i')!=1:raise ValueError('Uncooked virtual texture')
        layers,wb,hb,tile,border,nmips,w,h=self.read('8I')
        if layers!=1 or not wb==hb==1 or tile not in (64,128,256) or not 0<=border<=16 or not 1<=nmips<=16 or max(w,h)>16384:
            raise ValueError('Unsupported VT dimensions/layers')
        chunk_indices,mip_indices,offsets=self.array(),self.array(),self.array()
        types=[self.string() for _ in range(layers)]
        n=self.read('i')
        if not 1<=n<=64 or len(chunk_indices)!=n+1 or len(mip_indices)!=nmips+1:
            raise ValueError('VT table dimensions disagree')
        chunks=[]
        for i in range(n):
            size,codec_size=self.read('II');codec,codec_offset=self.read('BH');payload=self.bulk()
            if len(payload)!=size or codec_size>size or codec_offset>codec_size or codec not in (0,1,2,3,4,5):
                raise ValueError('Invalid VT chunk or codec')
            chunks.append(dict(payload=payload,codec=codec,size=size))
        level=max(0,math.ceil(math.log2(max(w,h)/maximum)))
        level=min(level,nmips-1)
        width,height=max(1,w>>level),max(1,h>>level)
        nx,ny=(width+tile-1)//tile,(height+tile-1)//tile
        image=np.zeros((1,height,width,4),'u1');coverage=np.zeros((ny,nx),bool)
        physical=tile+2*border
        for y in range(ny):
            for x in range(nx):
                morton=sum(((x>>b)&1)<<(2*b) | ((y>>b)&1)<<(2*b+1) for b in range(16))
                idx=int(mip_indices[level])+morton
                if idx>=int(mip_indices[level+1]) or idx>=len(offsets):raise ValueError('VT tile address outside source table')
                ci=int(np.searchsorted(chunk_indices,idx,side='right')-1)
                if ci>=len(chunks):raise ValueError('VT chunk index outside source')
                chunk=chunks[ci];begin=int(offsets[idx]);end=int(offsets[idx+1]) if idx+1<int(chunk_indices[ci+1]) else chunk['size']
                if not 0<=begin<end<=chunk['size']:raise ValueError('Missing/invalid source VT tile span')
                raw=chunk['payload'][begin:end]
                if chunk['codec']==5:raw=zlib.decompress(raw)
                elif chunk['codec']!=4:raise ValueError('Constant VT codec requires explicit evaluation')
                decoded=pixels(raw,types[0],physical,physical)[0]
                xx,yy=min(tile,width-x*tile),min(tile,height-y*tile)
                image[0,y*tile:y*tile+yy,x*tile:x*tile+xx]=decoded[border:border+yy,border:border+xx]
                coverage[y,x]=True
        assert coverage.all()
        return image,dict(layout='virtual_source_tiles',tile_size=tile,tile_border=border,virtual_mips=nmips,
                           chosen_mip=level,chosen_dimensions=[width,height],tile_count=int(coverage.sum()),
                           all_tiles_present=True,source_tile_codecs=sorted({c['codec'] for c in chunks}),
                           layer_formats=types)
