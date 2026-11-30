"""Build the expanded architecture without coarse building shells over it."""
import argparse
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix

BASE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(Path(__file__).resolve().parent))
from build_cracked_detailed import array_mesh, terrain, detail_camera
from build_resource_white_models import BY_ID, ASSOCIATIONS, build_mesh, camera_for, configure

OUT=BASE/'resources'/'exports-cracked-detailed-v2'


def collection(scene,name):
    result=bpy.data.collections.new(name)
    scene.collection.children.link(result)
    return result


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--preview-only',action='store_true')
    parser.add_argument('--rebuild',action='store_true')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    destination=OUT/'cracked-complete-buildings-v2.blend'
    if destination.exists() and not args.rebuild:
        raise FileExistsError('Use another version for manual edits; --rebuild is only for task-generated output')
    manifest=json.loads((OUT/'assembly-manifest.json').read_text(encoding='utf-8'))
    assert not manifest['failures'] and not manifest['missing_buffers']
    meshes={m['id']:m for m in json.loads((OUT/'mesh-manifest.json').read_text(encoding='utf-8'))['meshes']}
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene=bpy.context.scene
    scene.name='CRACKED_FULL_NEAR_ARCHITECTURE'
    configure(scene)
    ground_mat=bpy.data.materials.new('Neutral terrain')
    ground_mat.diffuse_color=(.54,.55,.56,1)
    white=bpy.data.materials.new('White architecture')
    white.diffuse_color=(.84,.85,.86,1)
    ground=terrain(collection(scene,'01_REAL_TERRAIN_2M'),ground_mat)
    rocks_collection=collection(scene,'02_ROCKS_HLOD_CONTEXT')
    reference=collection(scene,'REFERENCE_COMPLETE_COARSE_HLOD_HIDDEN')
    rocks=[]
    for k,a in ASSOCIATIONS.items():
        if a['group'] not in ('/Game/Maps/BuildMaps/Cracked','/Game/Maps/BuildMaps/Cracked_Warehouse'):
            continue
        obj=build_mesh(BY_ID[k],reference,white)
        if '_Rock_' in a['candidate_asset_path']:
            from build_resource_white_models import ROOT as old_root
            geometry=np.load(old_root/BY_ID[k]['geometry'])
            clone=array_mesh(obj.name+'_rock_context',geometry['vertices'],geometry['faces'],rocks_collection,white)
            for key in obj.keys():
                clone[key]=obj[key]
            rocks.append(clone)
    reference.hide_render=True
    reference.hide_viewport=True
    groups={
        'merged_building':collection(scene,'03_MERGED_NEAR_BUILDINGS_PREVIOUSLY_MISSING'),
        'named_building':collection(scene,'04_NAMED_NEAR_BUILDINGS_ALL_INSTANCES'),
        'merged_architecture_parts':collection(scene,'05_MERGED_ARCHITECTURAL_PARTS'),
        'architectural_fixture_or_prop':collection(scene,'06_DOORS_WINDOWS_STAIRS_FIXTURES_AND_PROPS')}
    warehouse=collection(scene,'07_WAREHOUSE_SEPARATE_SUBLEVEL_CAN_TOGGLE')
    warehouse['note']='Independent warehouse sublevel at original coordinates; destruction-after-event variant not loaded. Runtime loading conditions not independently verified.'
    fine,cache,by_placement=[],{},{}
    for item in manifest['instances']:
        info=meshes[item['mesh_id']]
        name=item['asset'].rsplit('/',1)[-1].removeprefix('SM_BatchH0_')
        if item['category']=='merged_building':
            name='MergedBuilding_'+item['mesh_id'].split('-')[1]
        else:
            name=name.rsplit('_',1)[0]
        name=name[:40]+'__'+item['id']
        target=warehouse if item['sublevel']=='warehouse' else groups[item['category']]
        if info['id'] in cache:
            obj=bpy.data.objects.new(name,cache[info['id']])
            target.objects.link(obj)
        else:
            data=np.load(OUT/info['geometry'])
            obj=array_mesh(name,data['vertices'],data['faces'],target,white)
            cache[info['id']]=obj.data
        obj.matrix_world=Matrix(item['matrix_blender'])
        obj['placement_id']=item['id']
        obj['source_record']=info['source']
        obj['source_geometry_sha256']=info['geometry_sha256']
        obj['candidate_asset_path']=item['asset']
        obj['source_package_record']=item['package_record']
        obj['source_component_index']=item['component_export_index']
        obj['source_instance_index']=item['instance_index']
        obj['native_instance_matrix']=item['is_native_instance']
        obj['category']=item['category']
        obj['sublevel']=item['sublevel']
        obj['vertex_layout_field']=info['vertex_layout_field']
        obj['name_from_decrypted_directory']=False
        fine.append(obj)
        by_placement[item['id']]=obj
    bpy.context.view_layer.update()
    buildings=[o for o in fine if o['category'] in ('merged_building','named_building')]
    objects=ground+rocks+fine
    print(f'Created {len(buildings)} building instances and {len(fine)-len(buildings)} architectural parts/props',flush=True)
    camera_for(scene,buildings)
    scene.render.filepath=str(OUT/'city-completed-v2.png')
    bpy.ops.render.render(write_still=True)
    for c in groups.values():
        c.hide_render=True
    warehouse.hide_render=True
    rocks_collection.hide_render=True
    reference.hide_render=False
    scene.render.filepath=str(OUT/'coarse-reference-same-camera.png')
    bpy.ops.render.render(write_still=True)
    reference.hide_render=True
    rocks_collection.hide_render=False
    for c in groups.values():
        c.hide_render=False
    warehouse.hide_render=False
    for record,label in [(969,'new-central-building'),(927,'new-east-building'),(1022,'new-building-cluster'),(1163,'hotel-with-parts')]:
        obj=next(o for o in fine if o['source_record'].startswith(f'record-{record:05}-'))
        detail_camera(scene,obj)
        scene.render.filepath=str(OUT/(label+'.png'))
        bpy.ops.render.render(write_still=True)
    camera_for(scene,ground+rocks+buildings)
    scene.render.filepath=str(OUT/'terrain-and-buildings-v2.png')
    bpy.ops.render.render(write_still=True)
    warehouse_objects=list(warehouse.objects)
    camera_for(scene,warehouse_objects)
    scene.render.filepath=str(OUT/'warehouse-separate-sublevel.png')
    bpy.ops.render.render(write_still=True)
    if args.preview_only:
        return
    camera_for(scene,buildings)
    for o in scene.objects:
        o.select_set(False)
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active=buildings[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT/'cracked-complete-buildings-v2.glb'),export_format='GLB',
                             use_selection=True,use_active_scene=True,export_apply=False,
                             export_cameras=False,export_lights=False,export_yup=True)
    for o in objects:
        o.select_set(False)
    notes=bpy.data.texts.new('START_HERE_建筑补全说明')
    notes.write('本版读取了此前因布局字段为2而遗漏的网格，并恢复原生实例矩阵。\n'
                '主场景使用完整已解析近景建筑批次，不再以低细节建筑壳叠在精细建筑上。\n'
                f'{len(buildings)}个建筑体/组合体，另有{len(fine)-len(buildings)}个建筑构件及道具实例；组合体不等于独立建筑栋数。\n'
                '完整低细节HLOD保留在REFERENCE分组并关闭，开启会与近景模型重复。岩石仍为HLOD。\n'
                '网格名称对应依据是排序、组数量、原位置几何交叉核对；并非解密索引。\n'
                '仓库为独立可切换子关卡，按原始位置展示，未混入事件后坍塌版本；未独立验证运行时的加载条件。\n'
                '当前已映射基础场景和仓库的可读取HQ建筑批次已无遗漏，不代表全部游戏近景、室内、破坏状态、碰撞均已恢复。\n'
                '原v1工程保留不改，资源仅在本地核验，未上传。\n')
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':
                space=area.spaces.active
                space.clip_end=10000
                space.overlay.show_floor=False
                space.overlay.show_axis_x=False
                space.overlay.show_axis_y=False
                space.shading.color_type='MATERIAL'
                space.shading.show_cavity=True
    bpy.ops.wm.save_as_mainfile(filepath=str(destination))
    report={'blend':str(destination),'terrain_tiles':len(ground),'rock_hlod_objects':len(rocks),
            'building_instances':len(buildings),'other_architectural_instances':len(fine)-len(buildings),
            'near_geometry_instances':len(fine),'unique_near_meshes':len(cache),'visible_mesh_objects':len(objects),
            'sublevel_instances':manifest['sublevel_counts'],
            'triangles':sum(len(o.data.polygons) for o in objects),
            'coarse_building_shells_visible':0,'original_hlod_preserved_hidden':len(reference.objects),
            'native_instance_arrays':len(manifest['native_instance_array_checks']),
            'missing_buffers_in_mapped_batches':len(manifest['missing_buffers']),
            'unparsed_eligible_components':len(manifest['failures']),
            'scope':'Base Cracked HQ batches plus separately toggleable Warehouse HQ sublevel; no after-destruction variants or gameplay collision',
            'complete_game_level':False}
    (OUT/'build-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps(report,indent=2),flush=True)


if __name__=='__main__':
    main()
