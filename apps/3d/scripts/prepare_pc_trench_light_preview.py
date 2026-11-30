"""Prepare the lightweight display textures; original recovery data is intact.

Opaque albedo: at most 256px, JPEG quality 85. Masked albedo: 256px lossless
RGBA PNG. Tangent normals: 128px PNG with unit-vector renormalization.
Terrain: rebake at 256px + gutters from source layers, keeping seams exact.
"""
import collections
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

from extract_pc_trench import OUT, write_json
from recover_pc_trench_materials import WORK
from bake_cracked_ground_basecolor import evaluate,linear

DEST=WORK/'preview-light'
PROFILE=dict(id='lightweight-128-256-v1',albedo_max_pixels=256,normal_max_pixels=128,
             opaque_albedo_format='JPEG',jpeg_quality=85,jpeg_subsampling=0,
             alpha_albedo_format='PNG',terrain_inner_pixels=256,terrain_gutter_pixels=2,
             terrain_format='PNG',geometry_decimation=False)


def file_info(path):
    return dict(file=path.relative_to(WORK).as_posix(),bytes=path.stat().st_size,
                sha256=hashlib.sha256(path.read_bytes()).hexdigest())


def resized_dimensions(image,maximum):
    ratio=min(1.,maximum/max(image.size))
    return tuple(max(1,round(n*ratio)) for n in image.size)


def materials():
    original=json.loads((WORK/'portable-materials.json').read_text('utf-8'))
    recipes=json.loads(json.dumps(original))
    folder=DEST/'textures';folder.mkdir(parents=True,exist_ok=True)
    converted,records={},[]
    def convert(relative,normal=False,preserve_alpha=False):
        source=WORK/relative
        source_hash=hashlib.sha256(source.read_bytes()).hexdigest()
        key=(source_hash,normal,preserve_alpha)
        if key in converted:return converted[key]
        with Image.open(source) as opened:
            image=opened.convert('RGBA')
        size=resized_dimensions(image,PROFILE['normal_max_pixels'] if normal else PROFILE['albedo_max_pixels'])
        filtered_cancellations=0;neutral_fallback_pixels=0
        if normal:
            value=np.asarray(image.convert('RGB').resize(size,Image.Resampling.BOX)).astype(np.float32)/127.5-1
            length=np.linalg.norm(value,axis=2,keepdims=True)
            bad=length[:,:,0]<.1
            filtered_cancellations=int(bad.sum())
            if np.any(bad):
                # Opposing source tangent vectors can cancel when reduced.
                # Use the nearest source vector there, not a random direction.
                nearest=np.asarray(image.convert('RGB').resize(size,Image.Resampling.NEAREST)).astype(np.float32)/127.5-1
                value[bad]=nearest[bad]
                length=np.linalg.norm(value,axis=2,keepdims=True)
                invalid=length[:,:,0]<.1
                neutral_fallback_pixels=int(invalid.sum())
                value[invalid]=[0,0,1]
                length=np.linalg.norm(value,axis=2,keepdims=True)
            value/=length
            result=Image.fromarray(np.clip(np.rint(value*127.5+127.5),0,255).astype('u1'),'RGB')
            suffix='-normal.png';mode='normal'
        elif preserve_alpha:
            # Premultiplied resizing avoids introducing dark fringes around
            # source transparent cutouts. Do not JPEG-compress opacity masks.
            result=image.convert('RGBa').resize(size,Image.Resampling.LANCZOS).convert('RGBA')
            suffix='-masked.png';mode='masked-albedo'
        else:
            result=image.convert('RGB').resize(size,Image.Resampling.LANCZOS)
            suffix='-color.jpg';mode='opaque-albedo'
        target=folder/(source_hash[:20]+suffix)
        if normal or preserve_alpha:result.save(target,format='PNG',optimize=True)
        else:result.save(target,format='JPEG',quality=85,subsampling=0,optimize=True)
        with Image.open(target) as decoded:
            assert decoded.size==size
            if preserve_alpha:assert np.array_equal(np.asarray(decoded)[:,:,3],np.asarray(result)[:,:,3])
            psnr=None
            if not normal and not preserve_alpha:
                a=np.asarray(result,dtype=np.float32);b=np.asarray(decoded.convert('RGB'),dtype=np.float32)
                mse=float(np.mean((a-b)**2));psnr=float(10*np.log10(255**2/mse)) if mse else 99.
        records.append(dict(source=relative,source_sha256=source_hash,source_size=list(image.size),
                            dimensions=list(size),role=mode,alpha_preserved_losslessly=preserve_alpha,
                            filtered_normal_cancellations=filtered_cancellations,
                            neutral_normal_fallback_pixels=neutral_fallback_pixels,jpeg_psnr_db=psnr,**file_info(target)))
        converted[key]=target.relative_to(WORK).as_posix()
        return converted[key]
    for number,(path,recipe) in enumerate(recipes['materials'].items(),1):
        if recipe['color_png']:
            recipe['original_color_png']=recipe['color_png']
            recipe['color_png']=convert(recipe['color_png'],preserve_alpha=recipe['blend_mode']=='BLEND_Masked')
        if recipe['normal_png']:
            recipe['original_normal_png']=recipe['normal_png']
            recipe['normal_png']=convert(recipe['normal_png'],normal=True)
        recipe['texture_profile']=PROFILE['id']
        if number%100==0:print('LIGHT_MATERIALS',number,'/',len(recipes['materials']),flush=True)
    recipes['preview_profile']=PROFILE
    write_json(DEST/'portable-materials.json',recipes)
    write_json(DEST/'image-manifest.json',dict(profile=PROFILE,images=records,
               counts=dict(collections.Counter(r['role'] for r in records)),
               bytes=sum(r['bytes'] for r in records),original_images_unchanged=True))
    print('LIGHT_IMAGES_DONE',len(records),'MiB',round(sum(r['bytes'] for r in records)/2**20,2),flush=True)


def ground():
    original=json.loads((WORK/'ground/ground-bake-report.json').read_text('utf-8'))
    packed=np.load(WORK/'ground/source-packed-weightmap.npz',allow_pickle=False)['packed'][:2018,:2018]
    textures=[linear(np.asarray(Image.open(WORK/'ground'/b['png']).convert('RGB'))) for b in original['layers']]
    parameters=original['parameters']
    folder=DEST/'ground';folder.mkdir(exist_ok=True)
    resolution,gutter,tile=PROFILE['terrain_inner_pixels'],PROFILE['terrain_gutter_pixels'],252
    length=resolution+gutter*2
    steps=(np.arange(length,dtype=np.float32)-gutter+.5)*tile/resolution
    tiles=[]
    for y0 in range(0,2016,tile):
        for x0 in range(0,2016,tile):
            pixels=np.empty((length,length,3),'u1')
            for row in range(0,length,64):
                pixels[row:row+64]=evaluate(packed,textures,parameters,x0+steps[None,:],y0+steps[row:row+64,None])
            path=folder/f'ground-x{x0:04}-y{y0:04}.png';Image.fromarray(pixels).save(path,optimize=True)
            tiles.append(dict(x=x0,y=y0,metres=tile,resolution=resolution,gutter=gutter,png=path.name,
                              bytes=path.stat().st_size,sha256=hashlib.sha256(path.read_bytes()).hexdigest()))
            if len(tiles)%8==0:print('LIGHT_GROUND',len(tiles),'/64',flush=True)
    by_xy={(t['x'],t['y']):t for t in tiles};seams=[]
    for (x,y),tile in by_xy.items():
        a=np.asarray(Image.open(folder/tile['png']))
        for dx,dy in ((252,0),(0,252)):
            other=by_xy.get((x+dx,y+dy))
            if not other:continue
            b=np.asarray(Image.open(folder/other['png']))
            one=a[:,-4:] if dx else a[-4:];two=b[:,:4] if dx else b[:4]
            error=int(np.max(np.abs(one.astype(int)-two.astype(int))))
            if error:raise ValueError('Light terrain texture seam differs')
            seams.append(error)
    original.update(tiles=tiles,seams_checked=len(seams),maximum_seam_error=max(seams),preview_profile=PROFILE)
    write_json(folder/'ground-bake-report.json',original)
    print('LIGHT_GROUND_DONE','MiB',round(sum(t['bytes'] for t in tiles)/2**20,2),'seams',len(seams),flush=True)


if __name__=='__main__':
    DEST.mkdir(parents=True,exist_ok=True)
    materials()
    ground()
