"""Build a new, clearly partial white scene from recovered native map data."""
import argparse
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix,Vector

sys.path.insert(0,str(Path(__file__).resolve().parent))
from project_paths import RESOURCES
from extract_selected_maps import MAPS,write_json


def inspection_faces(faces):
    """Keep the first of exact duplicate triangles; never weld/move vertices.

    Blender rejects duplicated polygons found in two native Fault HLODs. The
    complete original buffers remain in source-data; omissions are reported.
    """
    canonical=np.sort(faces,axis=1)
    degenerate=np.any(canonical[:,1:]==canonical[:,:-1],axis=1)
    if np.any(degenerate):raise ValueError('Source contains repeated-index triangles; explicit investigation required.')
    _,first=np.unique(canonical,axis=0,return_index=True)
    first.sort()
    return faces[first],len(faces)-len(first)


def array_mesh(name,vertices,faces,collection,material):
    data=bpy.data.meshes.new(name);data.vertices.add(len(vertices));data.vertices.foreach_set('co',np.asarray(vertices,np.float32).ravel())
    data.loops.add(faces.size);data.loops.foreach_set('vertex_index',np.asarray(faces,np.int32).ravel())
    data.polygons.add(len(faces));data.polygons.foreach_set('loop_start',np.arange(0,faces.size,3,dtype=np.int32))
    data.polygons.foreach_set('loop_total',np.full(len(faces),3,np.int32));data.update()
    if data.validate():raise ValueError('Source geometry required unaccounted repair: '+name)
    obj=bpy.data.objects.new(name,data);collection.objects.link(obj);data.materials.append(material);return obj


def group(scene,name):
    collection=bpy.data.collections.new(name);scene.collection.children.link(collection);return collection


def camera(scene,objects,top=False):
    # Native HLOD vertex pools can contain unreferenced outliers. Frame only
    # rendered triangles, without deleting or changing those source vertices.
    from validate_cracked_detailed import used_world_bounds
    points=[]
    for obj in objects:
        low,high=used_world_bounds(obj)
        points.extend(Vector((x,y,z)) for x in (low[0],high[0]) for y in (low[1],high[1]) for z in (low[2],high[2]))
    lo=Vector([min(p[i] for p in points) for i in range(3)]);hi=Vector([max(p[i] for p in points) for i in range(3)])
    centre=(lo+hi)/2;span=max(hi-lo)
    data=bpy.data.cameras.new('Top view' if top else 'Map overview');obj=bpy.data.objects.new(data.name,data);scene.collection.objects.link(obj)
    data.type='ORTHO';data.clip_start=.1;data.clip_end=max(10000,span*20)
    direction=Vector((0,0,1)) if top else Vector((.75,-.95,1.15)).normalized()
    obj.location=centre+direction*span*2;obj.rotation_euler=(centre-obj.location).to_track_quat('-Z','Y').to_euler()
    inverse=obj.rotation_euler.to_matrix().transposed();q=[inverse@(p-centre) for p in points]
    xspan=max(p.x for p in q)-min(p.x for p in q);yspan=max(p.y for p in q)-min(p.y for p in q)
    data.ortho_scale=max(xspan,yspan*scene.render.resolution_x/scene.render.resolution_y)*1.12
    obj.hide_set(True);scene.camera=obj
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':
                region=area.spaces.active.region_3d;region.view_location=centre;region.view_distance=span*1.3
                region.view_rotation=obj.rotation_euler.to_quaternion();region.view_perspective='PERSP'
                area.spaces.active.clip_end=max(10000,span*20);area.spaces.active.overlay.show_floor=False
    return obj,[list(lo),list(hi)]


def build_terrain(scene,source,material,step):
    path=source/'terrain-heightfield.npz'
    if not path.exists():return [],None
    report=json.loads((source/'terrain-recovery-report.json').read_text(encoding='utf-8'))
    dataset=np.load(path,allow_pickle=False);height=dataset['height_m'];xs=dataset['x_m'];ys=dataset['y_ue_m'];matrix=Matrix(dataset['matrix_blender'])
    objects=[];collection=group(scene,f'01_NATIVE_TERRAIN_{step}M')
    # Use shared derivatives from the complete recovered field at tile edges.
    dy,dx=np.gradient(height[::step,::step],step);normals=np.stack((-dx,dy,np.ones_like(dx)),axis=-1);normals/=np.linalg.norm(normals,axis=-1,keepdims=True)
    tile=252
    for row in range(0,height.shape[0]-1,tile):
        for col in range(0,height.shape[1]-1,tile):
            yy=np.arange(row,min(row+tile,height.shape[0]-1)+1,step);xx=np.arange(col,min(col+tile,height.shape[1]-1)+1,step)
            X,Y=np.meshgrid(xx,yy);vertices=np.c_[xs[X].ravel(),-ys[Y].ravel(),height[Y,X].ravel()]
            ids=np.arange(X.size,dtype=np.int32).reshape(X.shape);a=ids[:-1,:-1].ravel();b=ids[:-1,1:].ravel();c=ids[1:,:-1].ravel();d=ids[1:,1:].ravel()
            faces=np.r_[np.c_[a,c,b],np.c_[b,c,d]]
            obj=array_mesh(f'Terrain_{col:04}_{row:04}',vertices,faces,collection,material);obj.matrix_world=matrix
            obj['source_grid_origin_xy']=[col,row];obj['source_sample_spacing_m']=step;obj['terrain_source']='Verified plaintext CDLOD height samples'
            obj['native_holes_restored']=report['terrain_holes_restored']
            obj.data.polygons.foreach_set('use_smooth',np.ones(len(faces),bool));obj.data.normals_split_custom_set_from_vertices(normals[Y//step,X//step].reshape(-1,3))
            objects.append(obj)
    return objects,report


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--map',required=True,choices=tuple(MAPS));parser.add_argument('--rebuild',action='store_true')
    parser.add_argument('--terrain-step',type=int,choices=(2,4),help='Preview metres per sample; default 2m, or 4m for a source larger than 2.5km. Full 1m field remains unchanged.')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    root=RESOURCES/'maps'/args.map;source=root/'source-data';out=root/'exports';out.mkdir(parents=True,exist_ok=True)
    destination=out/(args.map+'-resource-white.blend')
    if destination.exists() and not args.rebuild:raise FileExistsError('Preserve possible manual edits; explicit --rebuild is required.')
    extraction=json.loads((root/'plain-main'/'report.json').read_text(encoding='utf-8'))['summary']
    if not extraction['plaintext_extraction_complete']:raise ValueError('Extraction is incomplete.')
    layout=json.loads((source/'hlod-layout.json').read_text(encoding='utf-8'))
    by_id={m['id']:m for m in json.loads((source/'mesh-manifest.json').read_text(encoding='utf-8'))['meshes']}
    bpy.ops.wm.read_factory_settings(use_empty=True);scene=bpy.context.scene;scene.name=args.map.upper()+'_SOURCE_WHITE_PARTIAL'
    scene.unit_settings.system='METRIC';scene.unit_settings.scale_length=1
    scene.render.engine='BLENDER_WORKBENCH';scene.render.resolution_x=1600;scene.render.resolution_y=1200;scene.render.resolution_percentage=100
    scene.render.image_settings.file_format='PNG';scene.view_settings.view_transform='Standard'
    scene.display.shading.light='STUDIO';scene.display.shading.color_type='MATERIAL';scene.display.shading.show_shadows=True
    scene.display.shading.show_cavity=True;scene.display.shading.cavity_type='BOTH';scene.display.shading.background_type='WORLD'
    scene.world=bpy.data.worlds.new('Inspection world');scene.world.color=(.055,.065,.08)
    white=bpy.data.materials.new('Source HLOD inspection white');white.diffuse_color=(.84,.85,.86,1)
    clay=bpy.data.materials.new('Native heightfield');clay.diffuse_color=(.54,.55,.56,1)
    terrain_step=args.terrain_step
    terrain_info=source/'terrain-recovery-report.json'
    if terrain_step is None:
        extent=json.loads(terrain_info.read_text(encoding='utf-8')) if terrain_info.exists() else {}
        terrain_step=4 if max(extent.get('width_m',0),extent.get('height_m',0))>2500 else 2
    ground,terrain_report=build_terrain(scene,source,clay,terrain_step)
    main_collection=group(scene,'02_SOURCE_MAIN_MAP_HLOD');variant_groups={};main_objects=[];hidden=[];outside=[];duplicate_omissions=[]
    outside_collection=None
    terrain_xy=None
    if ground:
        from validate_cracked_detailed import used_world_bounds
        terrain_boxes=np.stack([used_world_bounds(o) for o in ground])
        terrain_xy=np.stack((terrain_boxes[:,0,:2].min(axis=0),terrain_boxes[:,1,:2].max(axis=0)))
    for item in layout['associations']:
        is_main=item['group']==layout['main_group']
        if not is_main and item['group'] not in variant_groups:
            collection=group(scene,'OPTIONAL_'+item['group'].rsplit('/',1)[-1]);collection.hide_render=True;collection.hide_viewport=True;variant_groups[item['group']]=collection
        collection=main_collection if is_main else variant_groups[item['group']]
        info=by_id[item['id']];mesh=np.load(source/info['geometry'],allow_pickle=False)
        name=item['candidate_asset_path'].rsplit('/',1)[-1]+'__'+item['id'].split('-')[1]
        faces,duplicates=inspection_faces(mesh['faces'])
        if duplicates:duplicate_omissions.append({'id':item['id'],'candidate_asset_path':item['candidate_asset_path'],'duplicate_triangles':duplicates})
        obj=array_mesh(name,mesh['vertices'],faces,collection,white);obj.matrix_world=Matrix(item['matrix_blender'])
        obj['source_duplicate_triangles_omitted']=duplicates
        obj['source_mesh_id']=item['id'];obj['candidate_asset_path']=item['candidate_asset_path'];obj['name_from_decrypted_index']=False
        obj['association_evidence']=item['evidence'];obj['component_package_record']=item['package_record'];obj['component_export_index']=item['component_export_index']
        obj['detail_scope']='Source low-detail HLOD, not a verified near-detail building/interior'
        is_outside=False
        if is_main and terrain_xy is not None:
            # Some shipped Fault HLODs are entirely outside the landscape and
            # far below it (negative-X test cells). Keep them in the project,
            # not in the default map export or the framing of the map camera.
            vertices=mesh['vertices'][np.unique(faces)]
            matrix=np.asarray(item['matrix_blender']);world=vertices@matrix[:3,:3].T+matrix[:3,3]
            low=world[:,:2].min(axis=0);high=world[:,:2].max(axis=0)
            is_outside=bool(np.any(high<terrain_xy[0]) or np.any(low>terrain_xy[1]))
        obj['outside_source_terrain_xy']=is_outside
        if is_outside:
            if outside_collection is None:
                outside_collection=group(scene,'REFERENCE_OUTSIDE_TERRAIN_HIDDEN')
                outside_collection.hide_render=True;outside_collection.hide_viewport=True
            main_collection.objects.unlink(obj);outside_collection.objects.link(obj);outside.append(obj)
        else:(main_objects if is_main else hidden).append(obj)
    objects=[*ground,*main_objects]
    if not objects:raise ValueError('No verified terrain or map layout is available; refusing to invent a scene.')
    bpy.context.view_layer.update();default,bounds=camera(scene,objects)
    scene.render.filepath=str(out/'overview.png');bpy.ops.render.render(write_still=True)
    top,_=camera(scene,objects,top=True);scene.render.filepath=str(out/'top.png');bpy.ops.render.render(write_still=True)
    if main_objects:
        focused,_=camera(scene,main_objects);scene.render.filepath=str(out/'map-layout.png');bpy.ops.render.render(write_still=True)
    for obj in scene.objects:obj.select_set(obj in objects)
    bpy.context.view_layer.objects.active=objects[0]
    bpy.ops.export_scene.gltf(filepath=str(out/(args.map+'-resource-white.glb')),export_format='GLB',use_selection=True,
                              use_active_scene=True,export_apply=False,export_cameras=False,export_lights=False,export_yup=True)
    for obj in objects:obj.select_set(False)
    scene.camera=default
    scene['map_label']=MAPS[args.map]['label'];scene['complete_game_level_restored']=False;scene['source_platform']='Android backup; PC parity not verified'
    scene['terrain_holes_restored']=terrain_report['terrain_holes_restored'] if terrain_report else False
    bound_disagreements=terrain_report.get('nonhole_stored_bound_disagreements',[]) if terrain_report else []
    scene['terrain_stored_bound_disagreements']=len(bound_disagreements)
    guide=bpy.data.texts.new('START_HERE_恢复范围')
    guide.write(MAPS[args.map]['label']+' · 源资源初步白模\n\n'+
                '原始未加密负载经 SHA-1 校验；加密记录未读取。\n'+
                '地形保留源高度样本，字节范围与共享接缝已检查；场景外形来自 HLOD 低细节几何。\n'+
                ('注意：有 '+str(len(bound_disagreements))+' 个地形块的源边界值仍不一致，未修平或修改样本，不能当作全面验证的地形。\n' if bound_disagreements else '')+
                'HLOD 名称按路径分组、数量、顺序和分区坐标交叉推定，不是解密名称索引。\n'+
                '未把尚无可靠摆放关系的匿名精细网格堆到原点或随意放入地图。\n'+
                ('源远景模型含完全重复的三角面；仅在查看模型中去重，完整原缓冲保留，详见 build-report.json。\n' if duplicate_omissions else '')+
                ('完全位于源地形 XY 范围以外的 '+str(len(outside))+' 个源对象在 REFERENCE_OUTSIDE_TERRAIN_HIDDEN 分组保留，默认隐藏且不导出，未删除或挪动。\n' if outside else '')+
                '未完成精细建筑/室内、碰撞、通行、动态事件和完整材质，不能当作完整可玩关卡。\n'+
                ('本地图有原生地形孔洞附加数据，已保留但尚未应用到地形表面，洞口/隧道可能被地表遮挡。\n' if terrain_report and not terrain_report['terrain_holes_restored'] else '')+
                '原资源来自手游备份，未验证与 PC 比赛版本完全一致。\n')
    bpy.ops.wm.save_as_mainfile(filepath=str(destination))
    result={'map':args.map,'label':MAPS[args.map]['label'],'blend':destination.name,'glb':args.map+'-resource-white.glb',
            'terrain_tiles':len(ground),'terrain_preview_sample_spacing_m':terrain_step,
            'source_terrain_sample_spacing_m':1 if terrain_report else None,
            'main_map_hlod_objects':len(main_objects),'hidden_mode_variant_objects':len(hidden),
            'outside_terrain_hlod_objects_preserved_hidden':len(outside),
            'visible_mesh_objects':len(objects),'vertices':sum(len(o.data.vertices) for o in objects),
            'triangles':sum(len(o.data.polygons) for o in objects),'world_bounds_m':bounds,
            'terrain_holes_restored':scene['terrain_holes_restored'],'complete_game_level_restored':False,
            'source_duplicate_triangle_omissions':duplicate_omissions,
            'terrain_nonhole_bound_disagreements':len(bound_disagreements),
            'invented_geometry':False,'source_platform':'Android; PC parity unverified','textures_restored':False}
    write_json(out/'build-report.json',result);print('MAP_BUILD_DONE '+json.dumps(result,ensure_ascii=False),flush=True)


if __name__=='__main__':main()
