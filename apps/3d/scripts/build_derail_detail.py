"""Build a separate Derail native-detail white model, preserving the old model."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix

sys.path.insert(0,str(Path(__file__).resolve().parent))
from project_paths import RESOURCES
from extract_selected_maps import write_json
from build_selected_map import array_mesh,camera,group

ROOT=RESOURCES/'maps/derail';SOURCE=ROOT/'detail-data';OUT=ROOT/'exports-detailed'


def preview_faces(faces):
    canonical=np.sort(faces,axis=1);good=np.all(canonical[:,1:]!=canonical[:,:-1],axis=1)
    indices=np.flatnonzero(good);_,first=np.unique(canonical[good],axis=0,return_index=True);indices=indices[np.sort(first)]
    # UE's clockwise native front faces already compensate for our handedness
    # reflection. The older library reversed them; undo that in this new scene
    # so the geometric normals agree with the actual serialized TangentZ.
    return faces[indices][:,[0,2,1]],indices,{'source_triangles':len(faces),'preview_triangles':len(indices),
                                 'native_clockwise_front_faces_converted':True,
                                 'zero_index_area_faces_omitted':int((~good).sum()),
                                 'exact_duplicate_faces_omitted':int(good.sum()-len(indices))}


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--rebuild',action='store_true')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    OUT.mkdir(exist_ok=True);destination=OUT/'derail-detailed-white.blend'
    if destination.exists() and not args.rebuild:raise FileExistsError('Refusing to overwrite a possible hand-edited project')
    approved=[ROOT/'exports/derail-resource-white.blend',ROOT/'exports/derail-resource-white.glb']
    protected={str(p.relative_to(ROOT)):hashlib.file_digest(p.open('rb'),'sha256').hexdigest() for p in approved}
    manifest=json.loads((SOURCE/'assembly-manifest.json').read_text(encoding='utf-8'))
    if manifest['source_failures']:raise ValueError('Native component recovery has unresolved failures')
    bpy.ops.wm.open_mainfile(filepath=str(approved[0]));scene=bpy.context.scene;scene.name='DERAIL_NATIVE_DETAIL_WHITE'
    old=bpy.data.collections['02_SOURCE_MAIN_MAP_HLOD'];old.name='REFERENCE_ORIGINAL_HLOD_HIDDEN';old.hide_render=True;old.hide_viewport=True
    white=bpy.data.materials.new('Native-detail inspection white');white.diffuse_color=(.84,.85,.86,1)
    collections={};meshes={};mesh_report={};placements=[];visible=[];decal_objects=[]
    for placement in manifest['placements']:
        ident=placement['mesh_id'];info=manifest['mesh_definitions'][ident];cat=placement['category']
        if cat not in collections:
            c=group(scene,'DETAIL_'+cat.upper());collections[cat]=c
            if cat=='decal_mesh':c.hide_render=True;c.hide_viewport=True
        if ident not in meshes:
            geometry=np.load(SOURCE/info['geometry'],allow_pickle=False);faces,source_faces,changes=preview_faces(geometry['faces'])
            obj=array_mesh('DETAIL_'+ident,geometry['vertices'],faces,collections[cat],white)
            attrs=np.load(SOURCE/info['attributes'],allow_pickle=False)
            if len(attrs['normals']):
                obj.data.polygons.foreach_set('use_smooth',np.ones(len(faces),bool))
                obj.data.normals_split_custom_set_from_vertices(attrs['normals'])
            uv=attrs['uv0'].copy();uv[:,1]=1-uv[:,1];layer=obj.data.uv_layers.new(name='SOURCE_UV0')
            layer.uv.foreach_set('vector',uv[faces.ravel()].ravel())
            alpha=attrs['colours'][:,3].astype(np.int32) if len(attrs['colours']) else np.full(len(uv),-1,np.int32)
            attribute=obj.data.attributes.new('source_vertex_alpha','INT','POINT');attribute.data.foreach_set('value',alpha)
            meshes[ident]=obj.data;mesh_report[ident]={**changes,'source_normals':bool(len(attrs['normals']))}
        else:
            obj=bpy.data.objects.new('DETAIL_'+ident,meshes[ident]);collections[cat].objects.link(obj)
        obj.name=placement['id']+'__'+placement['asset'].rsplit('/',1)[-1]
        obj.matrix_world=Matrix(placement['matrix_blender']);obj['placement_id']=placement['id'];obj['source_mesh_id']=ident
        obj['candidate_asset_path']=placement['asset'];obj['source_group']=placement['group'];obj['category']=cat
        obj['source_package_record']=placement['package_record'];obj['source_component_index']=placement['component_export_index']
        obj['source_instance_index']=placement['instance_index'];obj['name_from_decrypted_index']=False
        obj['material_binding_complete']=False
        placements.append(obj)
        (decal_objects if cat=='decal_mesh' else visible).append(obj)
    terrain=[o for o in scene.objects if o.get('terrain_source')]
    visible=[*terrain,*visible]
    if 'decal_mesh' in collections:collections['decal_mesh'].hide_viewport=False
    bpy.context.view_layer.update()
    if 'decal_mesh' in collections:collections['decal_mesh'].hide_viewport=True
    scene.render.engine='BLENDER_WORKBENCH';scene.display.shading.color_type='MATERIAL'
    scene.render.resolution_x=1600;scene.render.resolution_y=1200;scene.render.resolution_percentage=100
    city=[o for o in placements if o['category']=='buildings']
    default,_=camera(scene,city or visible);scene.render.filepath=str(OUT/'detailed-white-overview.png');bpy.ops.render.render(write_still=True)
    for stage in ('S1','S2','S3','S4','S5'):
        objects=[o for o in city if o['source_group']==stage]
        if objects:
            camera(scene,objects);scene.render.filepath=str(OUT/(stage.lower()+'-detailed-white.png'));bpy.ops.render.render(write_still=True)
    for obj in scene.objects:obj.select_set(obj in visible)
    bpy.context.view_layer.objects.active=visible[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT/'derail-detailed-white.glb'),export_format='GLB',use_selection=True,
                              use_active_scene=True,export_apply=False,export_cameras=False,export_lights=False)
    for obj in scene.objects:obj.select_set(False)
    scene.camera=default;camera(scene,city or visible)
    scene['source_platform']='Android backup; PC parity not verified';scene['complete_game_level_restored']=False
    scene['terrain_holes_restored']=False;scene['detailed_source_geometry']=True
    guide=bpy.data.texts.new('START_HERE_断轨精细白模')
    guide.write('断轨 · 精细源网格检查白模\n\n使用源 H0 建筑／道具／岩石批次及原位道路铁路网格。\n'+
                '全部位置来自关卡组件及原生实例矩阵；未解密名称索引，候选关联依据保存在 detail-data。\n'+
                '旧 HLOD 在 REFERENCE_ORIGINAL_HLOD_HIDDEN 中保留，默认隐藏以免与精细模型重复。\n'+
                '尚无可确认材质的道路／地形贴花保留为隐藏分组，避免白色矩形遮盖地图。\n'+
                '原生地形孔洞尚未恢复，部分洞口和隧道可能被连续地表遮挡；不是完整碰撞／导航关卡。\n'+
                '本文件是独立白模；贴图版本另存，未覆盖原资源白模。\n')
    bpy.context.preferences.filepaths.save_version=0;bpy.ops.wm.save_as_mainfile(filepath=str(destination))
    for path in approved:
        if hashlib.file_digest(path.open('rb'),'sha256').hexdigest()!=protected[str(path.relative_to(ROOT))]:raise ValueError('Protected original model changed')
    report={'map':'derail','source_assets':len(meshes),'source_placements':len(placements),
            'visible_source_placements':len(placements)-len(decal_objects),'hidden_decal_instances':len(decal_objects),
            'terrain_tiles':len(terrain),'visible_mesh_objects':len(visible),'triangles':sum(len(o.data.polygons) for o in visible),
            'mesh_report':mesh_report,'original_model_sha256':protected,'original_models_unchanged':True,
            'complete_game_level_restored':False,'terrain_holes_restored':False,'source_names_decrypted':False}
    write_json(OUT/'white-build-report.json',report)
    print('DETAILED_WHITE_DONE '+json.dumps({k:v for k,v in report.items() if k!='mesh_report'},ensure_ascii=False),flush=True)


if __name__=='__main__':main()
