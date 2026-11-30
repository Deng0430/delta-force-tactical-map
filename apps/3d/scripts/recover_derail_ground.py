"""Recover selected maps' source ground layers and seam-safe colour bakes.

Source textures/weights are real; runtime shader conventions remain labelled
as a static inspection reconstruction, not an exact game-shader emulation.
"""
import hashlib
import argparse
import json
from pathlib import Path
import struct

import numpy as np
from PIL import Image

from project_paths import RESOURCES
from extract_selected_maps import write_json
from read_plain_unreal_packages import read_package,read_properties
from inspect_cracked_atlas_parameters import walk
from unreal_texture_io import read_texture,decode_mip,record_path
from bake_cracked_ground_basecolor import linear,srgb,sample_repeat

ROOT=RESOURCES/'maps/derail';RAW=ROOT/'plain-main';OUT=ROOT/'ground-data'
COMPONENT=16342
EXTENT=2016
LAYER_COUNT=8
RESOLUTION=1024
WEIGHT_TABLE=16386
ACTIVE_LAYERS=None


def source_layers():
    packages=json.loads((RAW/'package-metadata.json').read_text(encoding='utf-8'))['packages']
    package=next(p for p in packages if p['record']==COMPONENT)
    _,fname,resolve=read_package((RAW/package['source']).read_bytes());data=(RAW/package['export_source']).read_bytes()
    component=next(e for e in package['exports'] if any(p['name']=='LayerParameters' for p in e.get('properties',[])))
    tag=next(p for p in component['properties'] if p['name']=='LayerParameters')
    count=struct.unpack_from('<i',data,tag['data_offset'])[0];cursor=tag['data_offset']+53;layers=[];all_layers=[]
    for number in range(count):
        fields,cursor=read_properties(data,cursor,tag['data_offset']+tag['size'],fname,resolve)
        values={f['name']:f.get('value') for f in fields}
        all_layers.append({'layer':number,**values})
        if values['TextureHeightScaleOffsetParameters'][-1]==0:layers.append({'layer':number,**values})
    if cursor!=tag['data_offset']+tag['size'] or not layers:raise ValueError('Unexpected source ground parameters')
    # Some maps leave holes in the parameter array. Keep source layer IDs;
    # compacting it would shift every subsequent terrain texture assignment.
    end=max(row['layer'] for row in layers)+1
    return [{**row,'active':row['TextureHeightScaleOffsetParameters'][-1]==0,
             'source_texture_array_index':((row['TextureArrayIndexAndTillingStarEnd']>>16)&0xffff)
                 if row['TextureHeightScaleOffsetParameters'][-1]==0 else None}
            for row in all_layers[:end]]


def bindings(array_record,first_record,reference_record,reference_ties=False):
    mips,info=read_texture(RAW,array_record);array=decode_mip(next(m for m in mips if m['payload'] is not None),info['format'])
    if array.shape!=(LAYER_COUNT,256,256,4):raise ValueError('Unexpected low-res source array shape: '+str(array.shape))
    data=record_path(RAW,reference_record).read_bytes();tag=walk(data)[0]
    values=np.frombuffer(data,'<i4',count=tag['size']//4,offset=tag['body'])
    if values[0]!=LAYER_COUNT or len(values)!=1+LAYER_COUNT*3:raise ValueError('Unexpected dynamic array reference table')
    refs=values[1:].reshape(LAYER_COUNT,3)
    used=refs[:,0] if ACTIVE_LAYERS is None else refs[np.asarray(ACTIVE_LAYERS,bool),0]
    source_ordinals=sorted(set(used)-{0});source_count=len(source_ordinals)
    ordinal_index={value:index for index,value in enumerate(source_ordinals)}
    if not np.all(refs[:,2]==0):raise ValueError('Unexpected source reference ordinals')
    scores=np.zeros((LAYER_COUNT,source_count))
    for index in range(source_count):
        mips,texture=read_texture(RAW,first_record+2*index);mip=next(m for m in mips if m['width']==256 and m['payload'] is not None)
        pixels=decode_mip(mip,texture['format'])[0]
        for layer in range(LAYER_COUNT):scores[layer,index]=np.sqrt(np.mean((pixels[...,:3].astype(float)-array[layer,...,:3])**2))
    selected=scores.argmin(axis=1)
    ordered=np.sort(scores,axis=1)
    threshold=25 if info['format']=='PF_ASTC_5x5' else 7
    expected=np.array([ordinal_index.get(value,-1) for value in refs[:,0]]);active=expected>=0
    tie_ok=(np.all(expected[active]<source_count) and
            np.all(scores[np.arange(LAYER_COUNT)[active],expected[active]]-scores.min(axis=1)[active]<.05)) if reference_ties else False
    if ((not np.array_equal(selected[active],expected[active]) and not tie_ok) or scores.min(axis=1)[active].max()>threshold
            or (np.any((ordered[:,1]-ordered[:,0])[active]<5) and not tie_ok)):
        raise ValueError('Array reference and pixel identity disagree: '+json.dumps({'selected':(selected+1).tolist(),
                         'refs':refs[:,0].tolist(),'min_rmse':scores.min(axis=1).tolist(),'scores':scores.tolist()}))
    chosen=expected if tie_ok else selected
    return [{'layer':i,'source_record':first_record+2*int(chosen[i]) if active[i] else None,
             'array_record':array_record,'array_slice':i,'empty_source_reference':not bool(active[i]),
             'pixel_rmse':float(scores[i,chosen[i]]) if active[i] else None,
             'reference_name_index':int(refs[i,0]),'pixel_match_unique_at_margin_5':bool(ordered[i,1]-ordered[i,0]>=5),
             'source_reference_used_for_equivalent_candidates':bool(tie_ok)} for i in range(LAYER_COUNT)]


def weightmap():
    table_record=WEIGHT_TABLE
    size=1<<(EXTENT+1).bit_length();levels=size.bit_length()-8
    patch_count=sum((size//128>>m)**2 for m in range(levels))
    integer_count=2+patch_count*6
    data=record_path(RAW,table_record).read_bytes();tags=walk(data);tag=next(t for t in tags if t['size']==integer_count*4 and t['extra']==16)
    values=np.frombuffer(data,'<i4',count=integer_count,offset=tag['body'])
    if values[:2].tolist()!=[0,patch_count]:raise ValueError('Unexpected clipmap patch table')
    entries=values[2:].reshape(patch_count,6)
    if not np.all(entries[:,4:]==0):raise ValueError('Unknown patch subpaths')
    rank={value:i for i,value in enumerate(sorted(entries[:,3].tolist()))}
    grids={m:np.zeros((size>>m,size>>m,2),np.uint8) for m in range(levels)};coverage={m:np.zeros(g.shape[:2],np.uint8) for m,g in grids.items()}
    descriptors=[]
    for x,y,mip,name,_,_ in entries:
        record=table_record+2+2*rank[int(name)];mips,info=read_texture(RAW,record)
        pixels=decode_mip(next(m for m in mips if m['payload'] is not None),info['format'])[0]
        if pixels.shape!=(128,128,2) or info['format']!='PF_G16':raise ValueError('Unexpected clipmap patch format')
        yy,xx=int(y)*128,int(x)*128;grids[int(mip)][yy:yy+128,xx:xx+128]=pixels;coverage[int(mip)][yy:yy+128,xx:xx+128]+=1
        descriptors.append({'x':int(x),'y':int(y),'mip':int(mip),'source_record':record,'source_sha256':info['source_sha256']})
    for mip,grid in grids.items():
        valid_size=(EXTENT+2+(1<<mip)-1)>>mip;valid=grid[:valid_size,:valid_size]
        if not np.all(coverage[mip]==1) or np.any(valid>>3>=LAYER_COUNT) or np.any(valid[...,1]&7):raise ValueError('Weight map coverage/ID encoding disagreement')
        np.savez_compressed(OUT/f'weightmap-mip-{mip}.npz',packed=grid)
    mips,info=read_texture(RAW,COMPONENT-2);far=decode_mip(mips[0],info['format'])[0,...,0]
    # Derail's BigWeightmap_Mip1 preserves the packed byte (ID << 3), unlike
    # the older Cracked low-ID texture. Verify low bits before decoding it.
    shape=far.shape
    expected=grids[1][:shape[0],:shape[1],1]>>3
    encoded=float(np.mean((far>>3)==expected)) if not np.any(far&7) else 0
    direct=float(np.mean(far==expected))
    match=max(encoded,direct)
    if match<.98:raise ValueError('Clipmap candidate association fails independent far-ID check: '+str(match))
    return grids[0][:EXTENT+2,:EXTENT+2],descriptors,match


def evaluate(packed,textures,parameters,x,y):
    shape=np.broadcast_shapes(x.shape,y.shape);xx,yy=np.broadcast_arrays(x,y)
    px,py=np.clip(x-.5,0,EXTENT+1),np.clip(y-.5,0,EXTENT+1)
    ix,iy=np.floor(px).astype(np.int32),np.floor(py).astype(np.int32);tx,ty=px-ix,py-iy
    result=np.zeros((*shape,3),np.float32);total=np.zeros(shape,np.float32)
    for layer,image in enumerate(textures):
        weight=np.zeros(shape,np.float32)
        for ox,wx in ((0,1-tx),(1,tx)):
            for oy,wy in ((0,1-ty),(1,ty)):
                value=packed[np.minimum(iy+oy,EXTENT+1),np.minimum(ix+ox,EXTENT+1)]
                factor=(value[...,0]&7).astype(np.float32)/7
                weight+=(((value[...,0]>>3)==layer)*factor+((value[...,1]>>3)==layer)*(1-factor))*wx*wy
        mask=weight>1e-8
        if mask.any():
            if not parameters[layer]['active']:raise ValueError('Weight map uses a disabled source layer')
            scale=parameters[layer]['TillingParameter']
            colour=sample_repeat(image,xx[mask]*scale,(yy[mask]-EXTENT)*scale)
            result[mask]+=colour*weight[mask,None]
        total+=weight
    if not np.allclose(total,1,atol=1e-6):raise ValueError('Ground layer weights do not sum to 1')
    return srgb(result)


def main():
    global LAYER_COUNT,ACTIVE_LAYERS
    OUT.mkdir(exist_ok=True);directory=OUT/'baked';directory.mkdir(exist_ok=True)
    layers=source_layers();LAYER_COUNT=len(layers);ACTIVE_LAYERS=[row['active'] for row in layers]
    ref_data=record_path(RAW,COMPONENT+4).read_bytes();ref_tag=walk(ref_data)[0]
    ref_values=np.frombuffer(ref_data,'<i4',count=ref_tag['size']//4,offset=ref_tag['body'])
    if ref_values[0]!=LAYER_COUNT:raise ValueError('Source terrain layer slot count disagrees with array references')
    source_count=len(set(ref_values[1:].reshape(LAYER_COUNT,3)[np.asarray(ACTIVE_LAYERS,bool),0])-{0})
    base_array=COMPONENT+6+2*source_count
    normal_array=base_array+4+2*source_count
    colours=bindings(base_array,COMPONENT+6,COMPONENT+4,reference_ties=ROOT.name!='derail')
    normals=bindings(normal_array,base_array+4,base_array+2,reference_ties=ROOT.name!='derail')
    # The weight table follows the normal array, even with sparse layers.
    global WEIGHT_TABLE
    WEIGHT_TABLE=normal_array+2
    packed,patches,far_match=weightmap();library=json.loads((ROOT/'material-data/texture-library.json').read_text(encoding='utf-8'))
    textures={t['record']:t for t in library['textures']};linear_images=[]
    for layer in layers:
        index=layer['source_texture_array_index'] if layer['active'] else layer['layer']
        bind=colours[index]
        if bind['source_record'] is None:
            image_path=ROOT/'material-data'/textures[base_array]['images'][index]['path']
        else:image_path=ROOT/'material-data'/textures[bind['source_record']]['images'][0]['path']
        linear_images.append(linear(np.asarray(Image.open(image_path).convert('RGB'))))
    write_json(OUT/'source-report.json',{'layers':layers,'colour_bindings':colours,'normal_bindings':normals,
              'patches':patches,'far_material_id_match_fraction':far_match,'source_weight_encoding_verified':True,
              'complete_runtime_shader_recovered':False})
    resolution=RESOLUTION;gutter=2;length=resolution+2*gutter;steps=(np.arange(length,dtype=np.float32)-gutter+.5)*252/resolution;tiles=[]
    for y in range(0,EXTENT,252):
        for x in range(0,EXTENT,252):
            rgb=np.empty((length,length,3),np.uint8)
            for row in range(0,length,64):rgb[row:row+64]=evaluate(packed,linear_images,layers,x+steps[None,:],y+steps[row:row+64,None])
            path=directory/f'ground-x{x:04}-y{y:04}.png';Image.fromarray(rgb).save(path)
            tiles.append({'x':x,'y':y,'metres':252,'pixels':length,'inner_pixels':resolution,'gutter':gutter,
                          'png':str(path.relative_to(OUT)),'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
            print('GROUND_BAKED '+str(len(tiles))+'/'+str((EXTENT//252)**2),flush=True)
    by_xy={(t['x'],t['y']):t for t in tiles};seams=[]
    for (x,y),tile in by_xy.items():
        a=np.asarray(Image.open(OUT/tile['png']))
        for dx,dy in ((252,0),(0,252)):
            other=by_xy.get((x+dx,y+dy))
            if other is None:continue
            b=np.asarray(Image.open(OUT/other['png']));edge_a=a[:,-4:] if dx else a[-4:,:];edge_b=b[:,:4] if dx else b[:4,:]
            error=int(np.abs(edge_a.astype(int)-edge_b.astype(int)).max());seams.append(error)
            if error:raise ValueError('Baked ground seam mismatch')
    write_json(OUT/'bake-report.json',{'tiles':tiles,'seams_checked':len(seams),'max_rgb_seam_difference':max(seams),
               'shader_conventions':'Static UNORM3 layer blend, source tiling interpreted as repeats/metre; not independently game-render verified.',
               'normal_source_layers_preserved_but_not_baked':normals,'full_game_shader_recovered':False})
    print('GROUND_DONE '+str(len(tiles))+' tiles; seams '+str(len(seams)),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map',choices=('derail','fault','colosseum'),default='derail')
    parser.add_argument('--resolution',type=int,choices=(512,1024))
    args=parser.parse_args();ROOT=RESOURCES/'maps'/args.map;RAW=ROOT/'plain-main';OUT=ROOT/'ground-data'
    source=json.loads((ROOT/'source-data/terrain-recovery-report.json').read_text(encoding='utf-8'))
    COMPONENT=source['source_component_record'];EXTENT=source['width_m']
    if source['height_m']!=EXTENT:raise ValueError('Non-square terrain needs an explicit layout')
    RESOLUTION=args.resolution or (512 if EXTENT>2500 else 1024)
    main()
