"""Prepare portable base-colour/normal images from named source materials.

Layered material colour is an explicitly simplified static preview, not a
reconstruction of the full UE shader. No arbitrary replacement textures.
"""
import collections
import hashlib
import json

import numpy as np
from PIL import Image

from extract_pc_trench import OUT, write_json
from recover_pc_trench_materials import WORK
from bake_cracked_ground_basecolor import linear,srgb,sample_repeat
from pc_model_material_bindings import effective_material_paths


def active_materials():
    definitions=json.loads((WORK/'mesh-material-slots.json').read_text('utf-8'))
    sections=json.loads((WORK/'mesh-sections.json').read_text('utf-8'))['meshes']
    assembly=json.loads((OUT/'source-data/assembly-manifest.json').read_text('utf-8'))['instances']
    overrides={(o['package'],o['component']):o['materials'] for o in definitions['overrides']}
    used=collections.Counter()
    for item in assembly:
        if item['render_role']!='source_geometry':continue
        slots=effective_material_paths(item,definitions,overrides)
        for section in sections[item['mesh_id']]['sections']:
            slot=section['slot']
            used[slots[slot]]+=1
    return used


def main(resolution_limit=1024):
    recipes=json.loads((WORK/'material-recipes.json').read_text('utf-8'))['materials']
    decoded=json.loads((WORK/'decoded-textures.json').read_text('utf-8'))['textures']
    dest=WORK/'portable';dest.mkdir(exist_ok=True)
    used=active_materials();results={};failures=[];normal_files={}
    def image(path):
        info=decoded[path]
        if len(info['png_files'])!=1:raise ValueError('Material references multi-slice image')
        return np.asarray(Image.open(WORK/info['png_files'][0]).convert('RGBA'))
    for number,(path,count) in enumerate(sorted(used.items()),1):
        recipe=recipes[path];primary=recipe['primary_texture'];ident=hashlib.sha256(path.encode()).hexdigest()[:20]
        basefile=None;normalfile=None
        try:
            if primary:
                base=image(primary)
                if recipe['family']=='source_multilayer_static_preview':
                    resolution=resolution_limit
                    uv=(np.arange(resolution,dtype=np.float32)+.5)/resolution
                    output=np.empty((resolution,resolution,4),'u1')
                    raw_layers=[linear(image(p)[:,:,:3]) for p in recipe['color_layers']]
                    mask=image(recipe['blend_mask']).astype(np.float32)/255
                    for row in range(0,resolution,64):
                        u,v=np.broadcast_arrays(uv[None,:],uv[row:row+64,None]);shape=u.shape;uf,vf=u.ravel(),v.ravel()
                        weights=sample_repeat(mask[:,:,:3],uf,vf)[:,:len(raw_layers)]
                        total=weights.sum(axis=1)
                        weights[total<1e-6,0]=1
                        weights/=weights.sum(axis=1)[:,None]
                        colour=np.zeros((len(uf),3),np.float32)
                        for layer,texture in enumerate(raw_layers):
                            channel='RGB'[layer];n=layer+1
                            scale=recipe['scalars'].get(f'Texcoord_{n:02}_{channel}',1.)
                            factor=recipe['vectors'].get(f'BaseColorScaler_{n:02}_{channel}',[1,1,1,1])[:3]
                            colour+=sample_repeat(texture,uf*scale,vf*scale)*np.asarray(factor)*weights[:,layer,None]
                        output[row:row+64,:,:3]=srgb(colour).reshape(*shape,3)
                        output[row:row+64,:,3]=255
                    base=output
                else:
                    default_factor=recipe['vectors'].get('BaseColorScaler_01_R',[1,1,1,1]) if recipe['family']=='source_layer_primary_static_preview' else [1,1,1,1]
                    factor=recipe['vectors'].get('BaseColorScaler',default_factor)[:3]
                    if not np.allclose(factor,1):
                        base=base.copy();base[:,:,:3]=srgb(linear(base[:,:,:3])*np.asarray(factor))
                basefile=dest/(ident+'-color.png');Image.fromarray(base).save(basefile)
            normal=recipe['normal_texture']
            if normal and normal in decoded:
                if normal in normal_files:normalfile=normal_files[normal]
                else:
                    source=image(normal);xy=source[:,:,:2].astype(np.float32)/127.5-1
                    z=np.sqrt(np.maximum(0,1-np.sum(xy*xy,axis=2)))
                    converted=np.empty_like(source);converted[:,:,0]=source[:,:,0]
                    converted[:,:,1]=255-source[:,:,1]
                    converted[:,:,2]=np.clip(np.rint(z*127.5+127.5),0,255).astype('u1');converted[:,:,3]=255
                    normalfile=dest/(hashlib.sha256(normal.encode()).hexdigest()[:20]+'-normal.png')
                    Image.fromarray(converted).save(normalfile);normal_files[normal]=normalfile
            constant=recipe['vectors'].get('BaseColorScaler',[.65,.65,.65,1])
            results[path]=dict(asset=path,source_family=recipe['family'],instances=count,
                               color_png=basefile.relative_to(WORK).as_posix() if basefile else None,
                               normal_png=normalfile.relative_to(WORK).as_posix() if normalfile else None,
                               color_source=primary,normal_source=normal,blend_mask_source=recipe.get('blend_mask'),
                               source_material_chain=recipe['chain'],constant_color=constant,
                               blend_mode=recipe['blend_mode'],uv_scale_offset=recipe['vectors'].get('UVScale_Offset',[1,1,0,0]),
                               original_binding_verified=True,complete_shader_restored=False,
                               multilayer_blend_is_static_approximation=recipe['family']=='source_multilayer_static_preview')
        except (KeyError,ValueError) as error:failures.append(dict(asset=path,error=str(error)))
        if number%100==0:print('PORTABLE_MATERIALS',number,'/',len(used),flush=True)
    report=dict(materials=results,failures=failures,source_platform='PC',
                direct_source_basecolor=sum(r['source_family']=='source_basecolor' for r in results.values()),
                static_multilayer_previews=sum(r['multilayer_blend_is_static_approximation'] for r in results.values()),
                constant_or_unresolved=sum(not r['color_png'] for r in results.values()),
                exact_original_shader=False,normal_convention='Source RG tangent normal XY, Z reconstructed, DirectX green flipped to OpenGL')
    write_json(WORK/'portable-materials.json',report)
    print('PORTABLE_MATERIALS_DONE',{k:v for k,v in report.items() if k not in ('materials','failures')},'failed',len(failures),flush=True)
    if failures:print('FAILURES',failures[:8],flush=True)


if __name__=='__main__':main()
