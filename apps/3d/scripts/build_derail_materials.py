"""Apply source H0 atlases and ground colours to a copy of Derail detail white.

Custom rock materials remain unbound here; any inferred preview is separate.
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
from build_derail_detail import preview_faces
from build_selected_map import camera
from validate_cracked_detailed import read_vertices,read_faces

ROOT=RESOURCES/'maps/derail';SOURCE=ROOT/'detail-data';WORK=ROOT/'material-data';GROUND=ROOT/'ground-data';OUT=ROOT/'exports-detailed'


def image(path,data=False):
    result=bpy.data.images.load(str(path),check_existing=True)
    if data:result.colorspace_settings.name='Non-Color'
    result.alpha_mode='NONE';result.pack();return result


def material(name,base,normal=None,packed=None):
    m=bpy.data.materials.new(name);m.use_nodes=True;m['full_original_shader_restored']=False
    nodes=m.node_tree.nodes;nodes.clear();links=m.node_tree.links
    shader=nodes.new('ShaderNodeBsdfPrincipled');shader.name='Principled BSDF';shader.inputs['Roughness'].default_value=.85
    output=nodes.new('ShaderNodeOutputMaterial');links.new(shader.outputs['BSDF'],output.inputs['Surface'])
    tex=nodes.new('ShaderNodeTexImage');tex.name='SOURCE_BASECOLOR';tex.image=image(base);tex.interpolation='Linear'
    links.new(tex.outputs['Color'],shader.inputs['Base Color']);nodes.active=tex
    if normal:
        ntex=nodes.new('ShaderNodeTexImage');ntex.name='SOURCE_RG_NORMAL_OPENGL_RECONSTRUCTION';ntex.image=image(normal,True)
        nmap=nodes.new('ShaderNodeNormalMap');links.new(ntex.outputs['Color'],nmap.inputs['Color']);links.new(nmap.outputs['Normal'],shader.inputs['Normal'])
        m['normal_interpretation']='Source RG -> reconstructed Z, DirectX green inverted; not full original game shader.'
    if packed:
        source=nodes.new('ShaderNodeTexImage');source.name='SOURCE_PACKED_CHANNELS_PRESERVED_NOT_FULLY_ASSIGNED';source.image=image(packed,True)
        m['packed_ba_channels_preserved']=True
        m['packed_ba_shader_roles_verified']=False
    return m


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--rebuild',action='store_true')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    target=OUT/'derail-detailed-textured.blend';white=OUT/'derail-detailed-white.blend'
    if target.exists() and not args.rebuild:raise FileExistsError('Refusing to overwrite a possible manually edited textured project')
    protected={p.name:hashlib.file_digest(p.open('rb'),'sha256').hexdigest() for p in (white,OUT/'derail-detailed-white.glb')}
    manifest=json.loads((SOURCE/'assembly-manifest.json').read_text(encoding='utf-8'))
    lookup=json.loads((WORK/'h0-material-lookup.json').read_text(encoding='utf-8'))
    ground=json.loads((GROUND/'bake-report.json').read_text(encoding='utf-8'));ground_tiles={(t['x'],t['y']):t for t in ground['tiles']}
    bpy.ops.wm.open_mainfile(filepath=str(white));scene=bpy.context.scene;scene.name='DERAIL_DETAIL_SOURCE_TEXTURES'
    groups={g['group']:g for g in lookup['groups']};materials={};meshes={};unresolved=[];mapped=0
    objects=[o for o in scene.objects if o.get('placement_id')]
    for obj in objects:
        ident=obj['source_mesh_id'];info=manifest['mesh_definitions'][ident]
        if ident in meshes:
            obj['source_atlas_applied']=meshes[ident]['mapped_faces']>0
            if obj['source_atlas_applied']:mapped+=1
            continue
        geometry=np.load(SOURCE/info['geometry'],allow_pickle=False);attrs=np.load(SOURCE/info['attributes'],allow_pickle=False)
        faces,source_face_indices,omissions=preview_faces(geometry['faces'])
        if not np.array_equal(read_vertices(obj),geometry['vertices']) or not np.array_equal(read_faces(obj),faces):raise ValueError('White geometry unexpectedly changed')
        colours=attrs['colours'];group=groups.get(obj['source_group']);valid=np.zeros(len(faces),bool);face_ids=None
        if group and len(colours) and obj['category']!='rocks_and_nature':
            values=colours[faces,3].astype(np.int32);face_ids=values[:,0]
            valid=np.all(values==values[:,:1],axis=1)&(face_ids<group['material_count'])
        if valid.any():
            old=obj.data.materials[0];obj.data.materials.clear();indices=np.zeros(len(faces),np.int32)
            for number,material_id in enumerate(np.unique(face_ids[valid])):
                key=(group['group'],int(material_id));row=group['rows'][int(material_id)]
                if key not in materials:
                    materials[key]=material('SOURCE_'+key[0]+'_'+str(key[1]),WORK/row['basecolor']['path'],
                                             WORK/row['normal-opengl']['path'],WORK/row['packed-normal-data']['path'])
                    materials[key]['source_parameter_record']=group['parameter_record'];materials[key]['source_material_id']=int(material_id)
                obj.data.materials.append(materials[key]);indices[valid&(face_ids==material_id)]=number
            if np.any(~valid):indices[~valid]=len(obj.data.materials);obj.data.materials.append(old)
            obj.data.polygons.foreach_set('material_index',indices);mapped+=1
        meshes[ident]={'mapped_faces':int(valid.sum()),'unresolved_faces':int((~valid).sum()),'source_group':obj['source_group'],
                       'category':obj['category'],'material_ids':np.unique(face_ids[valid]).astype(int).tolist() if valid.any() else []}
        obj['source_atlas_applied']=bool(valid.any());obj['original_game_shader_fully_restored']=False
        if not valid.all():unresolved.append({'mesh_id':ident,'asset':obj['candidate_asset_path'],'category':obj['category'],
                                               'unresolved_faces':int((~valid).sum())})
    terrain=[o for o in scene.objects if o.get('terrain_source')]
    for obj in terrain:
        x,y=map(int,obj['source_grid_origin_xy']);tile=ground_tiles[x,y];m=material(f'SOURCE_GROUND_{x}_{y}',GROUND/tile['png'])
        obj.data.materials.clear();obj.data.materials.append(m);positions=read_vertices(obj)
        uv=np.empty((len(positions),2),np.float32);uv[:,0]=((positions[:,0]-x)/252*tile['inner_pixels']+tile['gutter'])/tile['pixels']
        uv[:,1]=1-(((2016-positions[:,1])-y)/252*tile['inner_pixels']+tile['gutter'])/tile['pixels']
        layer=obj.data.uv_layers.new(name='SOURCE_GROUND_COLOUR_BAKE');layer.uv.foreach_set('vector',uv[read_faces(obj).ravel()].ravel())
        obj.data.uv_layers.active=layer;obj['static_ground_colour_applied']=True
    visible=[o for o in scene.objects if o.type=='MESH' and not any(c.hide_render for c in o.users_collection)]
    scene.render.engine='BLENDER_WORKBENCH';scene.display.shading.color_type='TEXTURE'
    scene.display.shading.show_shadows=True;scene.display.shading.show_cavity=True
    scene.render.resolution_x=1600;scene.render.resolution_y=1200;scene.render.resolution_percentage=100
    city=[o for o in objects if o['category']=='buildings'];default,_=camera(scene,city)
    scene.render.filepath=str(OUT/'detailed-textured-overview.png');bpy.ops.render.render(write_still=True)
    for stage in ('S1','S2','S3','S4','S5'):
        buildings=[o for o in city if o['source_group']==stage]
        if buildings:
            camera(scene,buildings);scene.render.filepath=str(OUT/(stage.lower()+'-detailed-textured.png'));bpy.ops.render.render(write_still=True)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':area.spaces.active.shading.type='SOLID';area.spaces.active.shading.color_type='TEXTURE'
    for obj in scene.objects:obj.select_set(obj in visible)
    bpy.context.view_layer.objects.active=visible[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT/'derail-detailed-textured.glb'),export_format='GLB',use_selection=True,
                              use_active_scene=True,export_apply=False,export_cameras=False,export_lights=False)
    for obj in scene.objects:obj.select_set(False)
    scene.camera=default;camera(scene,city)
    guide=bpy.data.texts.new('START_HERE_源贴图范围')
    guide.write('断轨 · 精细模型与可确认源贴图\n\n六组 H0 源顶点编号、数字参数矩形表和分组图集共同用于基础色关联。\n'+
                '法线按 RG 数据重建 Z 并翻转绿色；打包图的全部原始通道保留为材质节点。\n'+
                '尚未确认的 B/A 着色器用途、透明混合、动态破坏、虚拟纹理合成未假装还原。\n'+
                '地面来自八层源纹理／权重的静态颜色烘焙，不是完整运行时地形着色器。\n'+
                '岩石自定义材质仍保留白色；推定预览若提供会另存，绝不标为已确认原绑定。\n'+
                '纹理已打包；旧白模与本次精细白模不覆盖。原生地形孔洞尚未恢复。\n')
    scene['full_original_game_shader_restored']=False;scene['source_textures_packed']=True
    bpy.context.preferences.filepaths.save_version=0;bpy.ops.wm.save_as_mainfile(filepath=str(target))
    for filename,digest in protected.items():
        if hashlib.file_digest((OUT/filename).open('rb'),'sha256').hexdigest()!=digest:raise ValueError('Protected white project changed')
    report={'source_atlas_instances':mapped,'source_atlas_materials_used':len(materials),'ground_tiles_textured':len(terrain),
            'mesh_reports':meshes,'unresolved_meshes':unresolved,'visible_mesh_objects':len(visible),
            'triangles':sum(len(o.data.polygons) for o in visible),'packed_images':len([i for i in bpy.data.images if i.packed_file]),
            'protected_white_sha256':protected,'all_original_game_textures_bound':False,
            'full_original_shader_restored':False,'inferred_rock_textures_applied':False}
    write_json(OUT/'textured-build-report.json',report)
    print('SOURCE_TEXTURED_DONE '+json.dumps({k:v for k,v in report.items() if k not in ('mesh_reports','unresolved_meshes')},ensure_ascii=False),flush=True)


if __name__=='__main__':main()
