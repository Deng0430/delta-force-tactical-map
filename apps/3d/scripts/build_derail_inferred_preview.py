"""User-approved inferred preview, separate from the source-bound scene.

Actual source PNGs and UV0 are used; original rock/road shader bindings have
NOT been recovered. Every such material and object is explicitly labelled.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parent))
from project_paths import RESOURCES
from extract_selected_maps import write_json
from build_derail_materials import material
from build_selected_map import camera

ROOT=RESOURCES/'maps/derail';WORK=ROOT/'material-data';OUT=ROOT/'exports-detailed';PREVIEW=WORK/'rock-preview'


def normal_preview(path,record):
    source=bpy.data.images.load(str(path),check_existing=True);source.colorspace_settings.name='Non-Color';source.alpha_mode='NONE'
    width,height=source.size;data=np.empty(width*height*4,np.float32);source.pixels.foreach_get(data)
    data=data.reshape(height,width,4);xy=data[...,:2]*2-1
    z=np.sqrt(np.maximum(0,1-np.sum(xy*xy,axis=-1)));vectors=np.dstack((xy[...,0],-xy[...,1],z))
    vectors/=np.maximum(np.linalg.norm(vectors,axis=-1,keepdims=True),1e-6)
    rgba=np.ones((height,width,4),np.float32);rgba[...,:3]=vectors*.5+.5
    output=PREVIEW/f'INFERRED-normal-{record:05}.png'
    image=bpy.data.images.new(f'INFERRED_DERIVED_NORMAL_{record}',width=width,height=height,alpha=True,float_buffer=False)
    image.colorspace_settings.name='Non-Color';image.pixels.foreach_set(rgba.ravel());image.filepath_raw=str(output);image.file_format='PNG';image.save()
    bpy.data.images.remove(image);return output


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--rebuild',action='store_true')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    target=OUT/'derail-detailed-inferred-preview.blend';source=OUT/'derail-detailed-textured.blend'
    if target.exists() and not args.rebuild:raise FileExistsError('Refusing to overwrite a possibly edited inferred preview')
    PREVIEW.mkdir(exist_ok=True)
    protected={p.name:hashlib.file_digest(p.open('rb'),'sha256').hexdigest() for p in (source,OUT/'derail-detailed-textured.glb',OUT/'derail-detailed-white.blend',OUT/'derail-detailed-white.glb')}
    library=json.loads((WORK/'texture-library-hd.json').read_text(encoding='utf-8'));textures={t['record']:t for t in library['textures']}
    bpy.ops.wm.open_mainfile(filepath=str(source));scene=bpy.context.scene;scene.name='DERAIL_INFERRED_MATERIAL_PREVIEW_ONLY'
    materials={};changes=[];seen={}
    for obj in scene.objects:
        if not obj.get('placement_id'):continue
        asset=obj['candidate_asset_path'];cat=obj['category'];pair=None;reason=None
        if cat=='rocks_and_nature':
            if 'Big_Rock' in asset or 'Large_Cliff' in asset:pair=(704,707)
            elif 'Fragments' in asset:pair=(813,816)
            else:pair=(1084,1087)
            reason='Source image content/UV review only; original custom rock-material reference not recovered.'
        elif obj['source_group']=='PCG' and cat!='decal_mesh':
            # These surfaces use game RVT compositing, which is not portable
            # to Principled/glTF. Add an explicitly inferred inspection skin.
            pair=(738,741) if 'Asphalt' in asset else (813,816)
            reason='Provisional road/rail-bed inspection skin for unresolved game RVT compositing; not the original shader binding.'
        if pair is None:continue
        if pair not in materials:
            base=WORK/textures[pair[0]]['images'][0]['path'];packed=WORK/textures[pair[1]]['images'][0]['path']
            derived=normal_preview(packed,pair[1]);m=material(f'INFERRED_PREVIEW_ONLY_{pair[0]}_{pair[1]}',base,derived,packed)
            m['original_material_binding_verified']=False;m['inferred_preview_only']=True
            m['source_texture_records']=list(pair);materials[pair]=m
        if obj.data.name not in seen:
            obj.data.materials.clear();obj.data.materials.append(materials[pair]);seen[obj.data.name]=pair
        elif seen[obj.data.name]!=pair:raise ValueError('Shared mesh received conflicting inferred materials')
        obj['original_material_binding_verified']=False;obj['inferred_material_preview_only']=True
        obj['inferred_texture_records']=list(pair);obj['inference_reason']=reason
        changes.append({'placement_id':obj['placement_id'],'mesh_id':obj['source_mesh_id'],'asset':asset,
                        'category':cat,'base_record':pair[0],'packed_record':pair[1],'reason':reason})
    visible=[o for o in scene.objects if o.type=='MESH' and not any(c.hide_render for c in o.users_collection)]
    city=[o for o in visible if o.get('category')=='buildings'];camera(scene,city)
    scene.render.filepath=str(OUT/'inferred-preview-overview.png');bpy.ops.render.render(write_still=True)
    for stage in ('S1','S2','S3','S4','S5'):
        selected=[o for o in city if o['source_group']==stage]
        if selected:
            camera(scene,selected);scene.render.filepath=str(OUT/(stage.lower()+'-inferred-preview.png'));bpy.ops.render.render(write_still=True)
    for obj in scene.objects:obj.select_set(obj in visible)
    bpy.context.view_layer.objects.active=visible[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT/'derail-detailed-inferred-preview.glb'),export_format='GLB',use_selection=True,
                              use_active_scene=True,export_apply=False,export_cameras=False,export_lights=False)
    for obj in scene.objects:obj.select_set(False)
    camera(scene,city)
    guide=bpy.data.texts.new('WARNING_推定材质预览不是原始绑定恢复')
    guide.write('本版按用户授权另行制作，源贴图版与精细白模均未覆盖。\n'+
                '岩石与道路／铁路床的附加材质是根据源图片、原 UV 和对象类别推定的检查皮肤。\n'+
                '它们不是恢复出的原始模型→材质索引，所有相关对象／材质均标记 INFERRED_PREVIEW_ONLY。\n'+
                '道路使用游戏运行时虚拟纹理合成；此预览皮肤不能称为原版道路着色器恢复。\n'+
                '没有重绘贴图、改变几何、移动物体或修改原 UV。原 PNG 与原始打包通道均保留。\n')
    scene['inferred_material_preview_only']=True;scene['original_rock_material_bindings_restored']=False
    bpy.context.preferences.filepaths.save_version=0;bpy.ops.wm.save_as_mainfile(filepath=str(target))
    for filename,digest in protected.items():
        if hashlib.file_digest((OUT/filename).open('rb'),'sha256').hexdigest()!=digest:raise ValueError('Protected source scene changed')
    report={'user_approved_inferred_preview':True,'inferred_instances':len(changes),'inferred_unique_meshes':len(seen),
            'rock_instances':sum(c['category']=='rocks_and_nature' for c in changes),
            'road_and_rail_instances':sum(c['category']!='rocks_and_nature' for c in changes),
            'changes':changes,'protected_model_sha256':protected,'source_models_unchanged':True,
            'original_material_bindings_verified':False,'geometry_uv_and_positions_modified':False,
            'visible_mesh_objects':len(visible),'triangles':sum(len(o.data.polygons) for o in visible)}
    write_json(OUT/'inferred-preview-build-report.json',report)
    print('INFERRED_PREVIEW_DONE '+json.dumps({k:v for k,v in report.items() if k not in ('changes','protected_model_sha256')},ensure_ascii=False),flush=True)


if __name__=='__main__':main()
