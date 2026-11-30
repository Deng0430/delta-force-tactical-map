"""Read the PC Retrowar CDLOD material/weightmap/texture-array sources."""
import argparse
import hashlib
import json
import struct

import numpy as np
from PIL import Image

from extract_pc_trench import Assets, OUT, MAP_PREFIX, write_json
from recover_pc_trench_materials import MaterialValues, decode, WORK
from read_plain_unreal_packages import read_package
from list_plain_pak_assets import Cursor


def collect():
    assets=Assets()
    assets.lookup(prefix=MAP_PREFIX+'Runtime/LandscapeCDLOD/')
    entries=[e for e in assets.entries.values() if e['path'].endswith(('.uasset','.uexp','.ubulk','.uptnl'))]
    assets.extract_entries(entries,'PC landscape material and clipmap assets')
    packages={}
    for entry in entries:
        if not entry['path'].endswith('.uasset'):continue
        ref='/Game/'+entry['path'].split('/Content/',1)[1][:-7]
        try:packages[ref]=decode(ref,assets.manifest)
        except (ValueError,IndexError) as error:packages[ref]=dict(asset=ref,error=str(error))
    scene=json.loads((OUT/'scene-packages.json').read_text('utf-8'))['packages']
    package=next(p for p in scene if p['asset_path'].endswith('/LandscapeCDLOD/LandscapeCDLOD.umap'))
    _,fname,resolve=read_package((OUT/package['header_file']).read_bytes())
    decoder=MaterialValues((OUT/package['export_file']).read_bytes(),fname,resolve)
    exports=[]
    for i,e in enumerate(package['exports'],1):
        exports.append(dict(index=i,name=e['name'],class_name=e['class'],
                            properties=e['properties'],values={t['name']:decoder.value(t) for t in e['properties']}))
    write_json(WORK/'terrain-packages.json',dict(packages=packages,scene=exports))
    print('PC_GROUND_PACKAGES',len(packages),'errors',sum('error' in p for p in packages.values()),flush=True)


def recover():
    from pc_texture_io import Reader
    from bake_cracked_ground_basecolor import evaluate,linear
    report=json.loads((WORK/'terrain-packages.json').read_text('utf-8'))
    packages=report['packages']
    manifest=json.loads((OUT/'extraction-manifest.json').read_text('utf-8'))
    output=WORK/'ground';output.mkdir(exist_ok=True)
    clip=next(p for p in packages.values() if p['asset'].endswith('/WeightmapClipmap'))
    root=next(e for e in clip['exports'] if e['outer']==0)
    _,fname,_=read_package((OUT/clip['header_file']).read_bytes())
    data=(OUT/clip['export_file']).read_bytes()
    tag=next(t for t in root['properties'] if t['name']=='SubTexture')
    cursor=Cursor(data,tag['data_offset'])
    if cursor.number('i')!=0:raise ValueError('Unexpected removed clipmap patches')
    count=cursor.number('i')
    if count!=340:raise ValueError('Unexpected PC clipmap patch count')
    packed=np.zeros((2048,2048,2),'u1');coverage=np.zeros((16,16),bool);sources=[]
    for _ in range(count):
        x,y,mip=[cursor.number('i') for j in range(3)]
        path=fname(cursor);sub=cursor.string()
        if sub:raise ValueError('Unexpected clipmap subobject path')
        if mip!=0:continue
        if not 0<=x<16 or not 0<=y<16 or coverage[y,x]:raise ValueError('Duplicate or out-of-range PC weight patch')
        reader=Reader(path,manifest);_,info=reader.decode(128)
        source=reader.ordinary_mips[0]
        if not(info['format']=='PF_G16' and source['width']==source['height']==128 and source['slices']==1):
            raise ValueError('Unexpected original packed weight format')
        pixels=np.frombuffer(source['payload'],'u1').reshape(128,128,2)
        packed[y*128:(y+1)*128,x*128:(x+1)*128]=pixels
        coverage[y,x]=True
        sources.append(dict(x=x,y=y,path=path,source_sha256=info['source_sha256']))
    assert cursor.pos==tag['data_offset']+tag['size'] and coverage.all()
    dta=next(e for e in report['scene'] if 'DTAComponent' in e['class_name'])['values']
    albedo_ref=dta['DynamicTextureArrays'][0].split('.')[0]
    albedo=next(e for e in packages[albedo_ref]['exports'] if e['outer']==0)['values']['TextureArray']
    layers=[p for p in dta['LayerParameters'] if p['TextureHeightScaleOffsetParameters'][-1]==0]
    if len(layers)!=len(albedo) or not all(0<p['TillingParameter']<10 for p in layers):raise ValueError('Ground texture array/parameters disagree')
    ids=np.stack((packed[:2018,:2018,0]>>3,packed[:2018,:2018,1]>>3))
    if ids.max()>=len(albedo):raise ValueError('Ground weight references a nonexistent source layer')
    textures=[];texture_report=[]
    for layer,path in enumerate(albedo):
        pixels,info=Reader(path,manifest).decode(1024)
        if pixels.shape[0]!=1:raise ValueError('Individual DTA source is not one texture')
        filename=output/f'layer-{layer:02}.png'
        Image.fromarray(pixels[0]).save(filename)
        textures.append(linear(pixels[0,:,:,:3]))
        texture_report.append(dict(layer=layer,path=path,png=filename.name,source_sha256=info['source_sha256'],tiling=layers[layer]['TillingParameter']))
    np.savez_compressed(output/'source-packed-weightmap.npz',packed=packed)
    resolution,gutter,tile=1024,2,252
    length=resolution+2*gutter
    steps=(np.arange(length,dtype=np.float32)-gutter+.5)*tile/resolution
    tiles=[]
    for y0 in range(0,2016,tile):
        for x0 in range(0,2016,tile):
            image=np.empty((length,length,3),'u1')
            for row in range(0,length,64):
                image[row:row+64]=evaluate(packed[:2018,:2018],textures,layers,x0+steps[None,:],y0+steps[row:row+64,None])
            filename=output/f'ground-x{x0:04}-y{y0:04}.png'
            Image.fromarray(image).save(filename)
            tiles.append(dict(x=x0,y=y0,metres=tile,resolution=resolution,gutter=gutter,png=filename.name,
                              sha256=hashlib.sha256(filename.read_bytes()).hexdigest()))
            if len(tiles)%8==0:print('PC_GROUND_BAKE',len(tiles),'/64',flush=True)
    by_xy={(t['x'],t['y']):t for t in tiles};seams=[]
    for (x,y),a in by_xy.items():
        image=np.asarray(Image.open(output/a['png']))
        for dx,dy in ((252,0),(0,252)):
            b=by_xy.get((x+dx,y+dy))
            if not b:continue
            other=np.asarray(Image.open(output/b['png']))
            first=image[:,-4:] if dx else image[-4:]
            second=other[:,:4] if dx else other[:4]
            error=int(np.max(np.abs(first.astype(int)-second.astype(int))))
            if error:raise ValueError('PC terrain bake seam mismatch')
            seams.append(error)
    result=dict(source_platform='PC',source_weights='Named SubTexture IntVector -> SoftObjectPath map, not lexical order',
                weight_patches=sources,weight_coverage_complete=True,source_texture_array=albedo_ref,
                layers=texture_report,parameters=layers,tiles=tiles,seams_checked=len(seams),maximum_seam_error=max(seams),
                material_layer_ids=sorted(np.unique(ids).astype(int).tolist()),
                complete_original_shader=False,approximation='Static source layer colour blending using UNORM3 weights and serialized tiling; dynamic wetness/height blend/distance changes not recreated')
    write_json(output/'ground-bake-report.json',result)
    print('PC_GROUND_DONE',len(layers),'layers',len(tiles),'tiles','seams',len(seams),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage',choices=('collect','bake'),default='collect')
    args=parser.parse_args()
    if args.stage=='collect':collect()
    else:recover()
