"""Build isolated, portable PC tank/IFV reference-pose previews."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

sys.dont_write_bytecode=True
import bpy
import numpy as np
from mathutils import Matrix

sys.path.insert(0,str(Path(__file__).resolve().parent))
from project_paths import RESOURCES
from build_selected_map import array_mesh,camera,group

ROOT=RESOURCES/'pc-1.101.37119.18/vehicles-and-game-ballistics'


def build(key):
    source=ROOT/'source-data';work=ROOT/'material-data';out=ROOT/'exports'/key
    out.mkdir(parents=True,exist_ok=True)
    blend=out/(key+'-pc-reference.blend');glb=blend.with_suffix('.glb')
    if blend.exists() or glb.exists():raise FileExistsError('Refusing to overwrite a vehicle preview')
    assembly=json.loads((source/'vehicle-assembly.json').read_text('utf-8'))
    vehicle=assembly['vehicles'][key];meshes={m['id']:m for m in assembly['meshes'].values()}
    portable=json.loads((work/'portable-materials.json').read_text('utf-8'))['materials']
    definitions=json.loads((work/'mesh-material-slots.json').read_text('utf-8'))['meshes']
    skeletal=json.loads((work/'skeletal-material-slots.json').read_text('utf-8'))['meshes']
    sections=json.loads((work/'mesh-sections.json').read_text('utf-8'))['meshes']
    bpy.ops.wm.read_factory_settings(use_empty=True);scene=bpy.context.scene
    scene.name=key.upper()+'_PC_SOURCE_REFERENCE_POSE'
    scene.unit_settings.system='METRIC';scene.unit_settings.scale_length=1
    scene.render.engine='BLENDER_WORKBENCH';scene.display.shading.color_type='TEXTURE';scene.display.shading.light='STUDIO'
    scene.display.shading.show_shadows=True;scene.display.shading.show_cavity=True;scene.display.shading.cavity_type='BOTH'
    scene.render.resolution_x=1400;scene.render.resolution_y=1000;scene.render.resolution_percentage=100
    scene.view_settings.view_transform='Standard';scene.world=bpy.data.worlds.new('Vehicle inspection world');scene.world.color=(.055,.065,.08)
    main=group(scene,'01_VEHICLE_SOURCE_PARTS');optional=group(scene,'REFERENCE_OPTIONAL_MODULES');optional.hide_viewport=True;optional.hide_render=True
    physics=group(scene,'REFERENCE_PHYSICS_BASE');physics.hide_viewport=True;physics.hide_render=True
    neutral=bpy.data.materials.new('Unresolved skeletal material - neutral');neutral.diffuse_color=(.45,.47,.45,1)
    materials={};images={};geometry={};mesh_checks={};visible=[]
    def image(path,normal=False):
        key=(str(path),normal)
        if key not in images:
            data=bpy.data.images.load(str(path),check_existing=True)
            if normal:data.colorspace_settings.name='Non-Color'
            data.pack();images[key]=data
        return images[key]
    def material(path):
        path=path.split('.')[0]
        if path in materials:return materials[path]
        recipe=portable.get(path)
        if not recipe:return neutral
        m=bpy.data.materials.new(Path(path).name);m.use_nodes=True;m['source_material_path']=path
        m['source_binding_verified']=True;m['full_original_shader_restored']=False
        nodes=m.node_tree.nodes;nodes.clear();shader=nodes.new('ShaderNodeBsdfPrincipled');shader.inputs['Roughness'].default_value=.8
        shader.inputs['Base Color'].default_value=recipe['constant_color'];output=nodes.new('ShaderNodeOutputMaterial')
        m.node_tree.links.new(shader.outputs['BSDF'],output.inputs['Surface'])
        if recipe['color_png']:
            tex=nodes.new('ShaderNodeTexImage');tex.image=image(work/recipe['color_png']);nodes.active=tex
            m.node_tree.links.new(tex.outputs['Color'],shader.inputs['Base Color'])
        if recipe['normal_png']:
            tex=nodes.new('ShaderNodeTexImage');tex.image=image(work/recipe['normal_png'],True);normal=nodes.new('ShaderNodeNormalMap')
            m.node_tree.links.new(tex.outputs['Color'],normal.inputs['Color']);m.node_tree.links.new(normal.outputs['Normal'],shader.inputs['Normal'])
        materials[path]=m;return m
    for item in vehicle['instances']:
        ident=item['mesh_id'];info=meshes[ident]
        collection=main if item['render_role']=='source_geometry' else physics if item['render_role']=='physics_base_reference' else optional
        if ident not in geometry:
            data=np.load(source/info['geometry'],allow_pickle=False);faces=data['faces'];canonical=np.sort(faces,axis=1)
            good=np.all(canonical[:,1:]!=canonical[:,:-1],axis=1);indices=np.flatnonzero(good)
            _,first=np.unique(canonical[good],axis=0,return_index=True);indices=np.sort(indices[first]);selected=faces[indices]
            obj=array_mesh(Path(info['asset']).name,data['vertices'],selected,collection,neutral)
            if len(data['normals']):
                obj.data.polygons.foreach_set('use_smooth',np.ones(len(selected),bool));obj.data.normals_split_custom_set_from_vertices(data['normals'])
            uv=data['uvs'].copy();uv[:,1]=1-uv[:,1];layer=obj.data.uv_layers.new(name='SOURCE_UV0')
            layer.uv.foreach_set('vector',uv[selected.ravel()].ravel())
            if ident in definitions:
                obj.data.materials.clear()
                for slot in definitions[ident]['material_slots']:obj.data.materials.append(material(slot['MaterialInterface']))
                face_slots=np.zeros(len(faces),np.int32)
                for section in sections[ident]['sections']:
                    begin=section['first_triangle'];face_slots[begin:begin+section['triangles']]=section['slot']
                obj.data.polygons.foreach_set('material_index',face_slots[indices])
            elif ident in skeletal and skeletal[ident]['whole_mesh_assignment_verified']:
                obj.data.materials.clear()
                obj.data.materials.append(material(skeletal[ident]['material_slots'][0]['MaterialInterface']))
            geometry[ident]=obj.data;mesh_checks[ident]={'vertices':len(data['vertices']),'triangles':len(selected),
                'source_faces_omitted':len(faces)-len(selected),'uv0_preserved_with_image_v_conversion':True}
        else:
            obj=bpy.data.objects.new(Path(info['asset']).name,geometry[ident]);collection.objects.link(obj)
        obj.name=item['component']+'__'+str(item['ordinal']);obj.matrix_world=Matrix(item['matrix_blender'])
        obj['source_instance_id']=item['id'];obj['source_asset_path']=item['asset'];obj['source_mesh_id']=ident
        obj['source_platform']='PC';obj['reference_pose_only']=True;obj['provenance']=item['provenance']
        if collection==main:visible.append(obj)
    bpy.context.view_layer.update();camera(scene,visible)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':area.spaces.active.shading.type='SOLID';area.spaces.active.shading.color_type='TEXTURE'
    scene.render.filepath=str(out/'overview.png');bpy.ops.render.render(write_still=True)
    selected={o.name for o in visible}
    for obj in scene.objects:obj.select_set(obj.name in selected)
    bpy.context.view_layer.objects.active=visible[0]
    bpy.ops.export_scene.gltf(filepath=str(glb),export_format='GLB',use_selection=True,use_active_scene=True,export_cameras=False,export_lights=False,export_extras=True)
    for obj in scene.objects:obj.select_set(False)
    guide=bpy.data.texts.new('START_HERE_载具参考姿态模型')
    guide.write('PC 原始具名模型的静态参考姿态展示。\n车体、炮塔、炮管与轮组按源蓝图装配，未用碰撞网格代替渲染模型。\n'+
        '轮组使用序列化变换；履带链节按源样条与间距作静态重现，运行时相位与变形未完全还原。\n'+
        '骨骼件导出参考姿态，不含完整骨骼动画；单材质部件恢复源绑定，多材质未分段部件保留中性材质。\n'+
        '额外武器模块与物理底盘单独隐藏保留，不代表游戏默认装备同时启用。\n'+
        '本文件不是可运行载具或物理/弹道模拟，不改变游戏安装目录。\n')
    bpy.context.preferences.filepaths.save_version=0;bpy.ops.wm.save_as_mainfile(filepath=str(blend))
    report={'vehicle':key,'source_blueprint':vehicle['blueprint'],'visible_objects':len(visible),
        'triangles':sum(len(o.data.polygons) for o in visible),'mesh_checks':mesh_checks,
        'packed_images':sum(bool(i.packed_file) for i in bpy.data.images),
        'reference_pose_only':True,'full_shader_restored':False,'runtime_track_animation_restored':False,
        'sha256':{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in (blend,glb)}}
    (out/'build-report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print('PC_VEHICLE_DONE',key,len(visible),'objects',report['triangles'],'triangles',flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--vehicle',choices=('mbt','ifv'),required=True)
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    build(args.vehicle)
