"""Create a self-contained PC Retrowar material preview, preserving geometry."""
import argparse
import collections
from contextlib import redirect_stdout
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parent))
from project_paths import PROJECT_ROOT,RESOURCES
from build_selected_map import camera

ROOT=RESOURCES/'pc-1.101.37119.18/maps/trench'
WORK=ROOT/'material-data'
SOURCE=ROOT/'source-data'
OUT=ROOT/'exports'


def main(rebuild=False,no_render=False,profile='lightweight',staging=False):
    global OUT
    OUT=ROOT/('exports-light-staging' if staging else 'exports')
    OUT.mkdir(exist_ok=True)
    target=OUT/'trench-pc-textured.blend'
    if target.exists() and not rebuild:raise FileExistsError('Do not overwrite possible manual edits; explicit --rebuild required')
    white=ROOT/'exports/trench-pc-white.blend'
    if white.exists():bpy.ops.wm.open_mainfile(filepath=str(white))
    else:
        # Future rebuilds do not depend on retaining an unwanted white project.
        from build_pc_trench import build
        build(no_render=True,scene_only=True)
    scene=bpy.context.scene
    bpy.context.preferences.filepaths.save_version=0
    recipe_path=WORK/('preview-light/portable-materials.json' if profile=='lightweight' else 'portable-materials.json')
    ground_folder=WORK/('preview-light/ground' if profile=='lightweight' else 'ground')
    portable=json.loads(recipe_path.read_text('utf-8'))
    if portable['failures']:raise ValueError('Portable material preparation has failures')
    recipes=portable['materials']
    definitions=json.loads((WORK/'mesh-material-slots.json').read_text('utf-8'))
    sections=json.loads((WORK/'mesh-sections.json').read_text('utf-8'))['meshes']
    overrides={(r['package'],r['component']):r['materials'] for r in definitions['overrides']}
    assembly={r['id']:r for r in json.loads((SOURCE/'assembly-manifest.json').read_text('utf-8'))['instances']}
    meshes={m['id']:m for m in json.loads((SOURCE/'mesh-manifest.json').read_text('utf-8'))['meshes']}
    materials={};images={};mesh_checks={};material_counts=collections.Counter()
    fallback=bpy.data.materials.new('Unresolved source lighting/constant - neutral preview')
    fallback.diffuse_color=(.55,.55,.55,1)
    def principled(m):
        m.node_tree.nodes.clear()
        shader=m.node_tree.nodes.new('ShaderNodeBsdfPrincipled');shader.name='Principled BSDF'
        output=m.node_tree.nodes.new('ShaderNodeOutputMaterial')
        m.node_tree.links.new(shader.outputs['BSDF'],output.inputs['Surface'])
        return shader
    def image(path,normal=False):
        contents=path.read_bytes();digest=hashlib.sha256(contents).hexdigest();key=(digest,normal)
        if key in images:return images[key]
        data=bpy.data.images.load(str(path),check_existing=False)
        data.name=('SOURCE_NORMAL_' if normal else 'SOURCE_COLOR_')+digest[:20]
        if normal:data.colorspace_settings.name='Non-Color'
        data.pack();data['packed_preview_sha256']=digest
        data['texture_profile']=portable.get('preview_profile',{}).get('id','standard-1024')
        data['preview_role']='normal' if normal else 'ground' if path.parent==ground_folder else 'albedo'
        if profile=='lightweight':
            settings=portable['preview_profile']
            limit=settings['normal_max_pixels'] if normal else settings['terrain_inner_pixels']+2*settings['terrain_gutter_pixels'] if path.parent==ground_folder else settings['albedo_max_pixels']
            if max(data.size)>limit:raise ValueError('Light preview image exceeds profile bound')
        images[key]=data
        return data
    def material(path):
        path=path.split('.')[0]
        if path in materials:return materials[path]
        recipe=recipes.get(path)
        if not recipe:return fallback
        m=bpy.data.materials.new(path.rsplit('/',1)[-1]);m.use_nodes=True
        m['source_material_path']=path
        m['original_binding_verified']=True
        m['complete_game_shader_restored']=False
        m['static_multilayer_approximation']=recipe['multilayer_blend_is_static_approximation']
        m['source_color_texture']=recipe['color_source'] or ''
        shader=principled(m);shader.inputs['Roughness'].default_value=.85
        shader.inputs['Base Color'].default_value=tuple(recipe['constant_color'])
        m.diffuse_color=tuple(recipe['constant_color'])
        uv=m.node_tree.nodes.new('ShaderNodeTexCoord').outputs['UV']
        sx,sy,ox,oy=recipe['uv_scale_offset']
        if [sx,sy,ox,oy]!=[1,1,0,0]:
            mapping=m.node_tree.nodes.new('ShaderNodeMapping')
            mapping.inputs['Scale'].default_value=(sx,sy,1)
            mapping.inputs['Location'].default_value=(ox,1-sy-oy,0)
            m.node_tree.links.new(uv,mapping.inputs['Vector']);uv=mapping.outputs['Vector']
        base=None
        if recipe['color_png']:
            base=m.node_tree.nodes.new('ShaderNodeTexImage');base.name='Source base colour / static layer bake'
            base.image=image(WORK/recipe['color_png'])
            m.node_tree.links.new(uv,base.inputs['Vector'])
            m.node_tree.links.new(base.outputs['Color'],shader.inputs['Base Color'])
            if recipe['blend_mode']=='BLEND_Masked':
                # Source albedo alpha only; unsupported opacity effects remain
                # explicitly outside the complete-shader restoration claim.
                m.node_tree.links.new(base.outputs['Alpha'],shader.inputs['Alpha'])
                m.surface_render_method='DITHERED'
        if recipe['normal_png']:
            tex=m.node_tree.nodes.new('ShaderNodeTexImage');tex.name='Source tangent normal converted to OpenGL'
            tex.image=image(WORK/recipe['normal_png'],True)
            m.node_tree.links.new(uv,tex.inputs['Vector'])
            normal=m.node_tree.nodes.new('ShaderNodeNormalMap')
            m.node_tree.links.new(tex.outputs['Color'],normal.inputs['Color'])
            m.node_tree.links.new(normal.outputs['Normal'],shader.inputs['Normal'])
        if base:m.node_tree.nodes.active=base
        materials[path]=m
        return m
    for mesh in bpy.data.meshes:
        ident=mesh.get('source_mesh_id')
        if not ident:continue
        data=np.load(SOURCE/meshes[ident]['geometry'],allow_pickle=False)
        faces=data['faces'];keys=np.sort(faces,axis=1);valid=np.all(keys[:,1:]!=keys[:,:-1],axis=1)
        selected=np.flatnonzero(valid);_,first=np.unique(keys[valid],axis=0,return_index=True);selected=np.sort(selected[first])
        slot_for_face=np.zeros(len(faces),np.int32)
        for section in sections[ident]['sections']:
            first=section['first_triangle'];slot_for_face[first:first+section['triangles']]=section['slot']
        assert len(selected)==len(mesh.polygons)
        mesh.materials.clear()
        for s in definitions['meshes'][ident]['material_slots']:mesh.materials.append(material(s['MaterialInterface']))
        mesh.polygons.foreach_set('material_index',slot_for_face[selected])
        uv=data['uvs'].copy();uv[:,1]=1-uv[:,1]
        mesh.uv_layers['SourceUV0'].data.foreach_set('uv',uv[faces[selected].ravel()].ravel())
        mesh_checks[ident]=dict(polygons=len(selected),used_slots=np.unique(slot_for_face[selected]).tolist(),
                               uv_v_reflected_for_image_origin=True)
    visible,ground=[],[]
    for obj in scene.objects:
        if obj.type!='MESH':continue
        ident=obj.get('source_instance_id')
        if ident:
            item=assembly[ident]
            override=overrides.get((item['package'],item['component']),[])
            slots=definitions['meshes'][item['mesh_id']]['material_slots']
            for slot in mesh_checks[item['mesh_id']]['used_slots']:
                source=override[slot] if slot<len(override) and override[slot]!='None' else slots[slot]['MaterialInterface']
                obj.material_slots[slot].link='OBJECT';obj.material_slots[slot].material=material(source)
                if item['render_role']=='source_geometry':material_counts[source.split('.')[0]]+=1
            obj['source_material_slots_restored']=True
            if item['render_role']=='source_geometry':visible.append(obj)
        else:
            assert obj.get('terrain_source');ground.append(obj)
    ground_report=json.loads((ground_folder/'ground-bake-report.json').read_text('utf-8'))
    ground_by_xy={(r['x'],r['y']):r for r in ground_report['tiles']}
    for obj in ground:
        col,row=list(obj['source_grid_origin_xy']);tile=ground_by_xy[col,row]
        m=bpy.data.materials.new(f'PC_Ground_SourceBlend_{col}_{row}');m.use_nodes=True
        shader=principled(m);shader.inputs['Roughness'].default_value=.9
        texture=m.node_tree.nodes.new('ShaderNodeTexImage');texture.image=image(ground_folder/tile['png']);texture.extension='EXTEND'
        m.node_tree.links.new(texture.outputs['Color'],shader.inputs['Base Color']);m.node_tree.nodes.active=texture
        obj.data.materials.clear();obj.data.materials.append(m)
        vertices=np.empty(len(obj.data.vertices)*3,np.float32);obj.data.vertices.foreach_get('co',vertices);vertices=vertices.reshape(-1,3)
        u=(vertices[:,0]-col)/252;v=(2016-vertices[:,1]-row)/252
        length=tile['resolution']+2*tile['gutter']
        uv=np.c_[(u*tile['resolution']+tile['gutter'])/length,1-(v*tile['resolution']+tile['gutter'])/length]
        indices=np.empty(len(obj.data.loops),np.int32);obj.data.loops.foreach_get('vertex_index',indices)
        layer=obj.data.uv_layers.new(name='PC_SourceGroundBakeUV');layer.data.foreach_set('uv',uv[indices].ravel())
        obj['source_ground_layer_count']=9;obj['ground_shader_is_static_preview']=True
    scene.name='RETROWAR_PC_SOURCE_TEXTURED_PREVIEW';scene['source_platform']='PC';scene['map_label']='堑壕战'
    scene['textures_restored']=True;scene['original_material_bindings_restored']=True;scene['complete_game_shader_restored']=False
    scene['texture_preview_profile']=portable.get('preview_profile',{}).get('id','standard-1024')
    scene['complete_game_level_restored']=False
    for text in list(bpy.data.texts):
        if text.name.startswith('START_HERE_'):bpy.data.texts.remove(text)
    note=bpy.data.texts.new('START_HERE_堑壕战PC贴图版说明')
    note.write('堑壕战 · PC 原始材质贴图预览\n\n模型几何、摆放和地形未变。\n'
               '材质按原始模型分段、材质槽、组件覆盖和父材质参数恢复，不按名称相似度猜贴图。\n'
               + ('轻量贴图：基础色最高256像素、法线128像素、地面256像素（另含接缝边）；不透明基础色JPEG质量85，透明与法线/地面保留PNG。\n' if profile=='lightweight' else 'PC 虚拟纹理从原始分块解码拼接；采用最大 1024 像素的源 mip。\n')+
               '地面使用九层原始纹理与原始权重，静态烘焙；各地块接缝已检查。\n'
               '复杂多层材质采用有标注的静态混合近似；并非完整原版着色器。\n'
               '部分灯具/运行时颜色使用常量预览，湿润、动态光照、距离混合未完整恢复。\n'
               '地形孔洞仍未恢复；贴花平面与重复远景 LOD 继续隐藏保留。\n'
               '全部使用的贴图已打包进工程和 GLB，不依赖游戏安装目录或白模文件。\n')
    objects=visible+ground
    scene.render.engine='BLENDER_WORKBENCH';scene.display.shading.color_type='TEXTURE'
    scene.display.shading.show_cavity=True;scene.display.shading.show_shadows=True
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':area.spaces.active.shading.type='SOLID';area.spaces.active.shading.color_type='TEXTURE'
    overview,bounds=camera(scene,objects)
    if not no_render:
        scene.render.filepath=str(OUT/'textured-overview.png');bpy.ops.render.render(write_still=True)
        camera(scene,objects,top=True);scene.render.filepath=str(OUT/'textured-top.png');bpy.ops.render.render(write_still=True)
        structures=[o for o in visible if any(t in o['source_asset_path'].lower() for t in ('building','trenches','bridge'))]
        centre=np.median([np.asarray(o.matrix_world)[:3,3] for o in structures],axis=0)
        focus=min(structures,key=lambda o:np.linalg.norm(np.asarray(o.matrix_world)[:3,3]-centre))
        centre=np.asarray(focus.matrix_world)[:3,3]
        local=[o for o in visible if np.linalg.norm(np.asarray(o.matrix_world)[:3,3]-centre)<110]
        camera(scene,local);scene.render.filepath=str(OUT/'textured-detail.png');bpy.ops.render.render(write_still=True)
    selection=set(objects)
    for obj in scene.objects:obj.select_set(obj in selection)
    bpy.context.view_layer.objects.active=objects[0]
    with (OUT/'textured-export-log.txt').open('w',encoding='utf-8') as log,redirect_stdout(log):
        bpy.ops.export_scene.gltf(filepath=str(OUT/'trench-pc-textured.glb'),export_format='GLB',use_selection=True,
                                  use_active_scene=True,export_apply=False,export_cameras=False,export_lights=False,
                                  export_yup=True,export_extras=True)
    for obj in objects:obj.select_set(False)
    camera(scene,objects);scene.render.filepath='//textured-overview.png'
    bpy.ops.wm.save_as_mainfile(filepath=str(target),compress=True)
    report=json.loads((ROOT/'exports/build-report.json').read_text('utf-8'))
    report.update(blend=target.name,glb='trench-pc-textured.glb',textures_restored=True,original_material_bindings_restored=True,
                  complete_original_shader=False,files=[],unique_packed_images=len(images),active_materials=len(material_counts),
                  source_constant_or_unresolved_materials=portable['constant_or_unresolved'],
                  static_multilayer_materials=portable['static_multilayer_previews'],mesh_material_checks=mesh_checks,
                  source_material_counts=dict(material_counts),world_bounds_m=bounds,
                  texture_preview_profile=portable.get('preview_profile',dict(id='standard-1024')),
                  model_geometry_and_placements_unchanged=True)
    for path in [target,OUT/'trench-pc-textured.glb']:
        with path.open('rb') as handle:digest=hashlib.file_digest(handle,'sha256').hexdigest()
        report['files'].append(dict(relative_path=path.relative_to(PROJECT_ROOT).as_posix(),bytes=path.stat().st_size,sha256=digest))
    (OUT/'textured-build-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print('PC_TEXTURED_BUILD_DONE',json.dumps({k:v for k,v in report.items() if k not in ('files','mesh_material_checks','source_material_counts','source_triangle_omissions')},ensure_ascii=False),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--rebuild',action='store_true');parser.add_argument('--no-render',action='store_true')
    parser.add_argument('--profile',choices=('lightweight','standard'),default='lightweight')
    parser.add_argument('--staging',action='store_true',help='Build/validate a replacement before retiring the current pair')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    main(args.rebuild,args.no_render,args.profile,args.staging)
