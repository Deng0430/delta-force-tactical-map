"""Build Fault/Colosseum inferred previews without intermediate model copies.

Geometry, UV0 and placements come from the plaintext recovery manifest.
Atlas IDs/rectangles are source-derived; association and custom materials are
explicitly labelled candidates, not decrypted original shader bindings.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import re
import sys

sys.dont_write_bytecode = True
import bpy
import numpy as np
from mathutils import Matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))
from project_paths import PROJECT_ROOT, RESOURCES
from extract_selected_maps import write_json
from build_selected_map import array_mesh, camera, group
from build_derail_detail import preview_faces
from build_derail_materials import material
from validate_cracked_detailed import read_vertices, read_faces, used_world_bounds


def digest(path):
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def fallback(key, asset, category):
    name=asset.lower()
    if key=='fault':
        if any(t in name for t in ('tree','grass','bush','vegetation','leaves','plant')):
            return 3041, 'Inferred source foliage base colour; full foliage shader is not restored.'
        if category=='rocks_and_nature':
            return (2142 if any(t in name for t in ('cliff','big_rock','large_rock')) else 219), 'Source rock candidate selected by image/UV review; not original binding.'
        if category=='roads_and_rail':
            return (3197 if any(t in name for t in ('rail','asphalt','bridge')) else 2136), 'Provisional source road inspection surface; game RVT is not restored.'
        return (3946 if 'building' in name else 3197), 'Unresolved custom material: inferred local stone/concrete inspection surface.'
    if category=='roads_and_rail' or '/PCG/' in asset:
        return (521 if any(t in name for t in ('stone','cobble','structure')) else 539 if 'asphalt' in name else 581), 'Inferred local road/soil/stone surface; runtime compositing is not restored.'
    return (1065 if category=='buildings' else 539), 'Unresolved custom material: inferred local stone/neutral inspection surface.'


def build(key, render):
    root=RESOURCES/'maps'/key;source=root/'detail-data';work=root/'material-data';out=root/'exports-detailed'
    out.mkdir(exist_ok=True)
    target=out/(key+'-detailed-inferred-preview.blend');glb=target.with_suffix('.glb')
    if target.exists() or glb.exists():
        raise FileExistsError('Existing inferred output is protected. Review/move it before rebuilding.')
    old=[root/'exports'/(key+'-resource-white'+suffix) for suffix in ('.blend','.glb')]
    protected={str(path.relative_to(PROJECT_ROOT)):digest(path) for path in old}
    manifest=json.loads((source/'assembly-manifest.json').read_text(encoding='utf-8'))
    if manifest['source_failures']:raise ValueError('Unresolved source instance failures')
    lookup=json.loads((work/'h0-material-lookup.json').read_text(encoding='utf-8'))
    groups={row['group']:row for row in lookup['groups']}
    ground=json.loads((root/'ground-data/bake-report.json').read_text(encoding='utf-8'))
    tiles={(row['x'],row['y']):row for row in ground['tiles']}
    library=json.loads((work/'texture-library.json').read_text(encoding='utf-8'))
    textures={row['record']:row for row in library['textures']}
    field=np.load(root/'source-data/terrain-heightfield.npz',allow_pickle=False)
    extent=len(field['x_m'])-1
    bpy.ops.wm.open_mainfile(filepath=str(old[0]));scene=bpy.context.scene
    scene.name=key.upper()+'_INFERRED_MATERIAL_PREVIEW_ONLY'
    coarse=bpy.data.collections['02_SOURCE_MAIN_MAP_HLOD']
    coarse.name='REFERENCE_ORIGINAL_HLOD_HIDDEN';coarse.hide_render=True;coarse.hide_viewport=True
    for collection in bpy.data.collections:
        if collection.name.startswith(('OPTIONAL_','REFERENCE_')):
            collection.hide_render=True;collection.hide_viewport=True
    terrain=[obj for obj in scene.objects if obj.get('terrain_source')]
    boxes=np.stack([used_world_bounds(obj) for obj in terrain])
    terrain_xy=np.stack((boxes[:,0,:2].min(axis=0),boxes[:,1,:2].max(axis=0)))
    materials={};mesh_cache={};mesh_reports={};collections_by_kind={};changes=[];visible=[];hidden=[]
    white=bpy.data.materials.new('UNRESOLVED inspection white');white.diffuse_color=(.75,.76,.77,1)
    for number,placement in enumerate(manifest['placements']):
        ident=placement['mesh_id'];info=manifest['mesh_definitions'][ident]
        cat=placement['category'];asset=placement['asset']
        if cat not in collections_by_kind:
            collection=group(scene,'DETAIL_'+cat.upper());collections_by_kind[cat]=collection
            if cat=='decal_mesh':collection.hide_render=True;collection.hide_viewport=True
        if ident not in mesh_cache:
            geometry=np.load(source/info['geometry'],allow_pickle=False)
            attrs=np.load(source/info['attributes'],allow_pickle=False)
            faces,_,omissions=preview_faces(geometry['faces'])
            obj=array_mesh('DETAIL_'+ident,geometry['vertices'],faces,collections_by_kind[cat],white)
            if len(attrs['normals']):
                obj.data.polygons.foreach_set('use_smooth',np.ones(len(faces),bool))
                obj.data.normals_split_custom_set_from_vertices(attrs['normals'])
            uv=attrs['uv0'].copy();uv[:,1]=1-uv[:,1]
            layer=obj.data.uv_layers.new(name='SOURCE_UV0');layer.uv.foreach_set('vector',uv[faces.ravel()].ravel())
            alpha=attrs['colours'][:,3].astype(np.int32) if len(attrs['colours']) else np.full(len(uv),-1,np.int32)
            obj.data.attributes.new('source_vertex_alpha','INT','POINT').data.foreach_set('value',alpha)
            group_info=groups.get(placement['group']);valid=np.zeros(len(faces),bool)
            if group_info and len(attrs['colours']) and cat!='rocks_and_nature':
                values=alpha[faces];ids=values[:,0]
                valid=np.all(values==values[:,:1],axis=1)&(ids>=0)&(ids<group_info['material_count'])
            obj.data.materials.clear();indices=np.zeros(len(faces),np.int32)
            if valid.any():
                for material_id in np.unique(ids[valid]):
                    token=('atlas',placement['group'],int(material_id));row=group_info['rows'][int(material_id)]
                    if token not in materials:
                        m=material('SOURCE_TABLE_CANDIDATE_'+key+'_'+token[1]+'_'+str(token[2]),
                                   work/row['basecolor']['path'],work/row['normal-opengl']['path'],work/row['packed-normal-data']['path'])
                        m['source_parameter_record']=group_info['parameter_record'];m['source_alpha_id']=int(material_id)
                        m['association_scope']='Source ID and rectangle table plus bounded atlas association; not decrypted material names.'
                        m['original_material_binding_verified']=False;materials[token]=m
                    slot=len(obj.data.materials);obj.data.materials.append(materials[token]);indices[valid&(ids==material_id)]=slot
            record=None;reason=None
            if not valid.all():
                record,reason=fallback(key,asset,cat);token=('inferred',record)
                if token not in materials:
                    path=work/textures[record]['images'][0]['path']
                    m=material('INFERRED_PREVIEW_ONLY_'+key+'_'+str(record),path)
                    m['original_material_binding_verified']=False;m['inferred_preview_only']=True
                    m['source_texture_record']=record;m['inference_reason']=reason;materials[token]=m
                indices[~valid]=len(obj.data.materials);obj.data.materials.append(materials[token])
            obj.data.polygons.foreach_set('material_index',indices)
            mesh_cache[ident]=obj.data
            mesh_reports[ident]={**omissions,'source_atlas_faces':int(valid.sum()),'inferred_custom_faces':int((~valid).sum()),
                'source_group':placement['group'],'candidate_asset':asset,'custom_texture_record':record,'reason':reason}
        else:
            obj=bpy.data.objects.new('DETAIL_'+ident,mesh_cache[ident]);collections_by_kind[cat].objects.link(obj)
        obj.name=placement['id']+'__'+asset.rsplit('/',1)[-1];obj.matrix_world=Matrix(placement['matrix_blender'])
        obj['placement_id']=placement['id'];obj['source_mesh_id']=ident;obj['candidate_asset_path']=asset
        obj['source_group']=placement['group'];obj['category']=cat
        obj['source_package_record']=placement['package_record'];obj['source_component_index']=placement['component_export_index']
        obj['source_instance_index']=placement['instance_index'];obj['inferred_material_preview_only']=True
        obj['original_material_binding_verified']=False;obj['name_from_decrypted_index']=False
        details=mesh_reports[ident]
        obj['source_atlas_applied']=bool(details['source_atlas_faces'])
        obj['custom_candidate_applied']=bool(details['inferred_custom_faces'])
        changes.append({'placement_id':placement['id'],'mesh_id':ident,'asset':asset,
                        'source_atlas_faces':details['source_atlas_faces'],
                        'custom_texture_record':details['custom_texture_record']})
        (hidden if cat=='decal_mesh' else visible).append(obj)
        if (number+1)%2000==0:print('DETAIL_OBJECTS '+key+' '+str(number+1),flush=True)
    # Hide genuinely out-of-map source objects; never move them into the map.
    outside_collection=group(scene,'REFERENCE_OUTSIDE_DETAIL_HIDDEN')
    outside_collection.hide_render=True;outside_collection.hide_viewport=True
    for collection in collections_by_kind.values():collection.hide_viewport=False
    bpy.context.view_layer.update()
    outside=[]
    for obj in visible:
        bounds=used_world_bounds(obj)
        if np.any(bounds[1,:2]<terrain_xy[0]) or np.any(bounds[0,:2]>terrain_xy[1]):
            for collection in list(obj.users_collection):collection.objects.unlink(obj)
            outside_collection.objects.link(obj);obj['outside_source_terrain_xy']=True;outside.append(obj)
    outside_names={obj.name for obj in outside};visible=[obj for obj in visible if obj.name not in outside_names]
    if 'decal_mesh' in collections_by_kind:collections_by_kind['decal_mesh'].hide_viewport=True
    for obj in terrain:
        x,y=map(int,obj['source_grid_origin_xy']);tile=tiles[x,y]
        m=material('SOURCE_STATIC_GROUND_'+key+'_'+str(x)+'_'+str(y),root/'ground-data'/tile['png'])
        m['full_original_shader_restored']=False;m['source_layer_bake']=True
        obj.data.materials.clear();obj.data.materials.append(m);positions=read_vertices(obj)
        uv=np.empty((len(positions),2),np.float32)
        uv[:,0]=((positions[:,0]-field['x_m'][0]-x)/252*tile['inner_pixels']+tile['gutter'])/tile['pixels']
        row=-field['y_ue_m'][0]-positions[:,1]
        uv[:,1]=1-((row-y)/252*tile['inner_pixels']+tile['gutter'])/tile['pixels']
        layer=obj.data.uv_layers.new(name='SOURCE_STATIC_GROUND_BAKE');layer.uv.foreach_set('vector',uv[read_faces(obj).ravel()].ravel())
        obj.data.uv_layers.active=layer;obj['static_ground_colour_applied']=True
    visible=terrain+visible;bpy.context.view_layer.update()
    scene.render.engine='BLENDER_WORKBENCH';scene.display.shading.color_type='TEXTURE'
    scene.display.shading.show_shadows=True;scene.display.shading.show_cavity=True
    scene.render.resolution_x=1440;scene.render.resolution_y=1000;scene.render.resolution_percentage=100
    buildings=[obj for obj in visible if obj.get('category')=='buildings']
    camera(scene,buildings or visible)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':
                area.spaces.active.shading.type='SOLID';area.spaces.active.shading.color_type='TEXTURE'
    if render:
        scene.render.filepath=str(work/'inspection/build-overview.png');bpy.ops.render.render(write_still=True)
    visible_names={obj.name for obj in visible}
    for obj in scene.objects:obj.select_set(obj.name in visible_names)
    bpy.context.view_layer.objects.active=visible[0]
    bpy.ops.export_scene.gltf(filepath=str(glb),export_format='GLB',use_selection=True,use_active_scene=True,
                              export_apply=False,export_cameras=False,export_lights=False)
    for obj in scene.objects:obj.select_set(False)
    scene['inferred_material_preview_only']=True;scene['original_material_bindings_restored']=False
    scene['full_original_game_shader_restored']=False;scene['source_textures_packed']=True
    scene['complete_game_level_restored']=False;scene['terrain_holes_restored']=False
    for text in list(bpy.data.texts):
        if text.name.startswith('START_HERE'):bpy.data.texts.remove(text)
    guide=bpy.data.texts.new('START_HERE_推定贴图并非原始绑定恢复')
    guide.write('精细源几何与推定材质预览\n\n'+
        '几何、UV0、原生矩阵来自已提取的明文数据；未解密资源名称索引。\n'+
        '建筑使用源编号/矩形表与有界图集关联；自定义材质为明确标注的源贴图试配。\n'+
        '地面是源纹理和源权重的静态烘焙，不是完整游戏 shader。\n'+
        '未恢复的贴花、事件变体和原远景 HLOD 隐藏保留，不混进主地图导出。\n'+
        '原生地形孔洞、完整室内、碰撞、导航、动态破坏和 PC 版本一致性未完全验证。\n'+
        ('断层：PCG 组的数量不一致，未强行按顺序关联，道路等恢复范围仍有限。\n' if key=='fault' else
         '斗兽场：源地形存在少量已记录的高度边界差异；未改写高度使其看似通过。\n'))
    bpy.context.preferences.filepaths.save_version=0;bpy.ops.wm.save_as_mainfile(filepath=str(target))
    for relative,expected in protected.items():
        if digest(PROJECT_ROOT/relative)!=expected:raise ValueError('Protected source model changed')
    report={'map':key,'user_approved_inferred_preview':True,'source_meshes_used':len(mesh_cache),
        'source_placements':len(changes),'visible_mesh_objects':len(visible),
        'triangles':sum(len(obj.data.polygons) for obj in visible),'terrain_tiles':len(terrain),
        'hidden_decal_instances':len(hidden),'outside_detail_instances_preserved_hidden':len(outside),
        'source_atlas_instances':sum(bool(obj.get('source_atlas_applied')) for obj in visible),
        'custom_candidate_instances':sum(bool(obj.get('custom_candidate_applied')) for obj in visible),
        'packed_images':sum(bool(image.packed_file) for image in bpy.data.images),
        'mesh_reports':mesh_reports,'changes':changes,'protected_model_sha256':protected,
        'model_sha256':{str(path.relative_to(PROJECT_ROOT)):digest(path) for path in (target,glb)},
        'source_models_unchanged':True,'original_material_bindings_verified':False,
        'geometry_uv0_and_positions_modified':False,'full_original_game_shader_restored':False,
        'inference_scope':'Source tables and bounded atlas association; all unresolved custom materials explicitly inferred.',
        'unassociated_groups':manifest.get('unassociated_groups',[])}
    write_json(out/'inferred-preview-build-report.json',report)
    print('ADDITIONAL_INFERRED_DONE '+json.dumps({k:v for k,v in report.items() if k not in ('mesh_reports','changes')},ensure_ascii=False),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map',required=True,choices=('fault','colosseum'));parser.add_argument('--render',action='store_true')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    build(args.map,args.render)
