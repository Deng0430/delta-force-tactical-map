"""Build a compact, packed PC Skyline preview using exact matrix instances."""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0,str(Path(__file__).resolve().parent))
from pc_skyline_common import ROOT, SOURCE, WORK, EXPORT, NAME, WORLD, VERSION, PROFILE
from project_paths import PROJECT_ROOT
from build_selected_map import array_mesh, build_terrain, group
from build_pc_trench import clean_faces
from pc_model_material_bindings import effective_material_paths

MODEL_STEM='skyline-pc-textured'
TERRAIN_STEP=2


def node_group():
    tree=bpy.data.node_groups.new('PC source matrices - shared mesh instances','GeometryNodeTree')
    tree.interface.new_socket(name='Geometry',in_out='INPUT',socket_type='NodeSocketGeometry')
    sock=tree.interface.new_socket(name='Source',in_out='INPUT',socket_type='NodeSocketObject')
    tree.interface.new_socket(name='Geometry',in_out='OUTPUT',socket_type='NodeSocketGeometry')
    nodes=tree.nodes;links=tree.links
    inp=nodes.new('NodeGroupInput');out=nodes.new('NodeGroupOutput')
    info=nodes.new('GeometryNodeObjectInfo');info.inputs['As Instance'].default_value=True
    info.transform_space='ORIGINAL';links.new(inp.outputs['Source'],info.inputs['Object'])
    inst=nodes.new('GeometryNodeInstanceOnPoints')
    links.new(inp.outputs['Geometry'],inst.inputs['Points']);links.new(info.outputs['Geometry'],inst.inputs['Instance'])
    matrix=nodes.new('GeometryNodeInputNamedAttribute');matrix.data_type='FLOAT4X4'
    matrix.inputs['Name'].default_value='source_transform'
    transform=nodes.new('GeometryNodeSetInstanceTransform')
    links.new(inst.outputs['Instances'],transform.inputs['Instances'])
    links.new(matrix.outputs['Attribute'],transform.inputs['Transform'])
    links.new(transform.outputs['Instances'],out.inputs['Geometry'])
    return tree,sock.identifier


def frame(scene,bounds,top=False,detail=False):
    lo,hi=[Vector(p) for p in bounds];centre=(lo+hi)/2;span=max(hi-lo)
    data=bpy.data.cameras.new('Skyline inspection camera');obj=bpy.data.objects.new(data.name,data)
    scene.collection.objects.link(obj);data.type='ORTHO';data.clip_end=20000
    direction=Vector((0,0,1)) if top else Vector((.75,-.95,1.15)).normalized()
    obj.location=centre+direction*span*2;obj.rotation_euler=(centre-obj.location).to_track_quat('-Z','Y').to_euler()
    corners=[Vector((x,y,z)) for x in (lo.x,hi.x) for y in (lo.y,hi.y) for z in (lo.z,hi.z)]
    inv=obj.rotation_euler.to_matrix().transposed();q=[inv@(p-centre) for p in corners]
    data.ortho_scale=max(max(p.x for p in q)-min(p.x for p in q),
                         (max(p.y for p in q)-min(p.y for p in q))*scene.render.resolution_x/scene.render.resolution_y)*1.05
    obj.hide_set(True);scene.camera=obj
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':
                space=area.spaces.active;space.clip_end=20000;space.overlay.show_floor=False
                r=space.region_3d;r.view_location=centre;r.view_distance=span*1.1
                r.view_rotation=obj.rotation_euler.to_quaternion();r.view_perspective='PERSP'
    return obj


def build(rebuild=False,no_render=False):
    EXPORT.mkdir(parents=True,exist_ok=True)
    target=EXPORT/(MODEL_STEM+'.blend')
    if target.exists() and not rebuild:raise FileExistsError('Explicit --rebuild required to replace an existing preview')
    library=json.loads((SOURCE/'mesh-manifest.json').read_text('utf-8'))
    assembly=json.loads((SOURCE/'assembly-manifest.json').read_text('utf-8'))
    if library['failures'] or assembly['failures']:raise ValueError('Resolve geometry and placement errors before building')
    portable=json.loads((WORK/'preview-light/portable-materials.json').read_text('utf-8'))
    definitions=json.loads((WORK/'mesh-material-slots.json').read_text('utf-8'))
    sections=json.loads((WORK/'mesh-sections.json').read_text('utf-8'))
    if portable['failures'] or sections['failures']:raise ValueError('Resolve source material/section errors before building')
    recipes=portable['materials'];by_id={m['id']:m for m in library['meshes']}
    overrides={(r['package'],r['component']):r['materials'] for r in definitions['overrides']}
    bpy.ops.wm.read_factory_settings(use_empty=True);bpy.context.preferences.filepaths.save_version=0
    scene=bpy.context.scene;scene.name=WORLD.upper()+'_PC_LIGHT_TEXTURED'
    scene.unit_settings.system='METRIC';scene.unit_settings.scale_length=1
    scene.render.engine='BLENDER_WORKBENCH';scene.render.resolution_x=1600;scene.render.resolution_y=1200
    scene.render.resolution_percentage=100;scene.render.image_settings.file_format='PNG'
    scene.view_settings.view_transform='Standard';scene.world=bpy.data.worlds.new('Skyline preview world')
    scene.world.color=(.06,.07,.08);scene.display.shading.light='STUDIO'
    scene.display.shading.color_type='TEXTURE';scene.display.shading.show_shadows=True
    scene.display.shading.show_cavity=True;scene.display.shading.background_type='WORLD'
    images={};mats={}
    def image(path,normal=False):
        digest=hashlib.sha256(path.read_bytes()).hexdigest();key=(digest,normal)
        if key in images:return images[key]
        img=bpy.data.images.load(str(path),check_existing=False);img.pack()
        img.name=('PC_Normal_' if normal else 'PC_Color_')+digest[:20]
        img['packed_sha256']=digest;img['normal_texture']=normal
        if normal:img.colorspace_settings.name='Non-Color'
        images[key]=img;return img
    def material(path):
        path=path.split('.')[0]
        if path in mats:return mats[path]
        recipe=recipes.get(path)
        m=bpy.data.materials.new(path.rsplit('/',1)[-1]);m.use_nodes=True
        m['source_material_path']=path;m['complete_original_shader']=False
        nodes=m.node_tree.nodes;links=m.node_tree.links;shader=nodes.get('Principled BSDF')
        constant=recipe['constant_color'] if recipe else [.55,.55,.55,1]
        shader.inputs['Base Color'].default_value=constant;shader.inputs['Roughness'].default_value=.85
        m.diffuse_color=constant
        if recipe:
            uv=nodes.new('ShaderNodeTexCoord').outputs['UV']
            sx,sy,ox,oy=recipe['uv_scale_offset']
            if [sx,sy,ox,oy]!=[1,1,0,0]:
                mapping=nodes.new('ShaderNodeMapping');mapping.inputs['Scale'].default_value=(sx,sy,1)
                mapping.inputs['Location'].default_value=(ox,1-sy-oy,0);links.new(uv,mapping.inputs['Vector'])
                uv=mapping.outputs['Vector']
            for normal,field in ((False,'color_png'),(True,'normal_png')):
                if not recipe[field]:continue
                tex=nodes.new('ShaderNodeTexImage');tex.image=image(WORK/recipe[field],normal)
                links.new(uv,tex.inputs['Vector'])
                if normal:
                    norm=nodes.new('ShaderNodeNormalMap');links.new(tex.outputs['Color'],norm.inputs['Color'])
                    links.new(norm.outputs['Normal'],shader.inputs['Normal'])
                else:
                    links.new(tex.outputs['Color'],shader.inputs['Base Color']);nodes.active=tex
                    if recipe['blend_mode']=='BLEND_Masked':
                        links.new(tex.outputs['Alpha'],shader.inputs['Alpha']);m.surface_render_method='DITHERED'
        mats[path]=m;return m
    prototypes=group(scene,'SOURCE_MESH_PROTOTYPES_HIDDEN');prototypes.hide_render=True
    categories={};tree,source_socket=node_group();shared={};omissions={}
    batches=collections.defaultdict(list);bounds=[]
    for index,item in enumerate(assembly['instances']):
        if item['render_role']!='source_geometry':continue
        effective=effective_material_paths(item,definitions,overrides)
        batches[item['mesh_id'],effective,item['scene_group']].append((index,item))
        bounds.append(item['world_bounds'])
    for number,((ident,slots,category),items) in enumerate(batches.items(),1):
        if ident not in shared:
            info=by_id[ident];data=np.load(SOURCE/info['geometry'],allow_pickle=False)
            vertices=data['vertices'];raw=data['faces'];faces,omitted=clean_faces(raw)
            obj=array_mesh(info['asset'].rsplit('/',1)[-1],vertices,faces,prototypes,material(slots[0]))
            mesh=obj.data
            uv=data['uvs'].copy();uv[:,1]=1-uv[:,1]
            mesh.uv_layers.new(name='SourceUV0').data.foreach_set('uv',uv[faces.ravel()].ravel())
            if len(data['normals']):
                mesh.polygons.foreach_set('use_smooth',np.ones(len(faces),bool))
                mesh.normals_split_custom_set_from_vertices(data['normals'])
            raw_slots=np.zeros(len(raw),np.int32)
            for s in sections['meshes'][ident]['sections']:
                raw_slots[s['first_triangle']:s['first_triangle']+s['triangles']]=s['slot']
            keys=np.sort(raw,axis=1);valid=np.all(keys[:,1:]!=keys[:,:-1],axis=1)
            selected=np.flatnonzero(valid);_,first=np.unique(keys[valid],axis=0,return_index=True);selected=np.sort(selected[first])
            mesh.materials.clear()
            for slot in definitions['meshes'][ident]['material_slots']:mesh.materials.append(material(slot['MaterialInterface']))
            mesh.polygons.foreach_set('material_index',raw_slots[selected])
            mesh['source_mesh_id']=ident;mesh['source_asset_path']=info['asset']
            mesh['selected_original_lod']=True;mesh['source_normals_applied']=bool(len(data['normals']))
            obj.hide_set(True);obj.hide_render=True
            shared[ident]=(mesh,{})
            if any(omitted.values()):omissions[ident]=omitted
        mesh,variants=shared[ident]
        if slots not in variants:
            # Object Info geometry does not reliably preserve OBJECT-linked
            # material overrides in instanced Workbench previews. Bind the
            # resolved source variant to mesh DATA instead, sharing identical
            # variants and copying geometry only when the material set differs.
            variant_mesh=mesh if not variants else mesh.copy()
            face_materials=np.empty(len(variant_mesh.polygons),np.int32)
            variant_mesh.polygons.foreach_get('material_index',face_materials)
            variant_mesh.materials.clear()
            for path in slots:variant_mesh.materials.append(material(path))
            variant_mesh.polygons.foreach_set('material_index',face_materials)
            proto=bpy.data.objects.new('PROTO_'+ident+'_'+str(len(variants)),variant_mesh);prototypes.objects.link(proto)
            proto.hide_set(True);proto.hide_render=True;variants[slots]=proto
        if category not in categories:categories[category]=group(scene,'02_PC_'+category)
        points=bpy.data.meshes.new('Matrix points '+ident);points.vertices.add(len(items))
        matrices=np.array([i['matrix_blender'] for _,i in items],np.float32)
        attr=points.attributes.new('source_transform','FLOAT4X4','POINT')
        attr.data.foreach_set('value',matrices.transpose(0,2,1).ravel())
        rows=points.attributes.new('source_assembly_row','INT','POINT');rows.data.foreach_set('value',np.array([i for i,_ in items],np.int32))
        obj=bpy.data.objects.new('Instances_'+ident+'_'+str(number),points);categories[category].objects.link(obj)
        modifier=obj.modifiers.new('Exact source matrix instances','NODES');modifier.node_group=tree
        if hasattr(modifier,'properties'):
            getattr(modifier.properties.inputs,source_socket).value=variants[slots]
        else:modifier[source_socket]=variants[slots]
        obj['source_mesh_id']=ident;obj['source_instance_count']=len(items);obj['source_scene_group']=category
        obj['source_materials_json']=json.dumps(slots);obj['source_platform']='PC'
        if number%500==0:print('SKYLINE_COMPACT_BATCHES',number,'/',len(batches),flush=True)
    ground_mat=material('PC source ground fallback')
    terrain,terrain_report=build_terrain(scene,SOURCE,ground_mat,TERRAIN_STEP)
    ground_folder=WORK/'preview-light/ground'
    gr=json.loads((ground_folder/'ground-bake-report.json').read_text('utf-8'))
    terrain_data=np.load(SOURCE/'terrain-heightfield.npz',allow_pickle=False)
    xs,ys=terrain_data['x_m'],terrain_data['y_ue_m']
    tiles={(t['x'],t['y']):t for t in gr['tiles']}
    for obj in terrain:
        col,row=obj['source_grid_origin_xy'];tile=tiles[col,row];tw,th=tile['metres_xy']
        m=bpy.data.materials.new('PC_Ground_'+str(col)+'_'+str(row));m.use_nodes=True
        shader=m.node_tree.nodes.get('Principled BSDF');shader.inputs['Roughness'].default_value=.95
        tex=m.node_tree.nodes.new('ShaderNodeTexImage');tex.image=image(ground_folder/tile['png']);tex.extension='EXTEND'
        m.node_tree.links.new(tex.outputs['Color'],shader.inputs['Base Color']);m.node_tree.nodes.active=tex
        obj.data.materials.clear();obj.data.materials.append(m)
        vertices=np.empty(len(obj.data.vertices)*3,np.float32);obj.data.vertices.foreach_get('co',vertices);vertices=vertices.reshape(-1,3)
        u=(vertices[:,0]-xs[col])/tw;v=(-vertices[:,1]-ys[row])/th
        length=tile['resolution']+2*tile['gutter']
        uv=np.c_[(u*tile['resolution']+tile['gutter'])/length,1-(v*tile['resolution']+tile['gutter'])/length]
        loops=np.empty(len(obj.data.loops),np.int32);obj.data.loops.foreach_get('vertex_index',loops)
        obj.data.uv_layers.new(name='GroundUV').data.foreach_set('uv',uv[loops].ravel())
    bpy.context.view_layer.update()
    extent=np.asarray(bounds);lo=extent[:,0,:].min(axis=0);hi=extent[:,1,:].max(axis=0)
    bounds=[lo.tolist(),hi.tolist()]
    scene['source_platform']='PC';scene['map_label']=NAME;scene['source_game_version']=VERSION
    scene['texture_profile']=json.dumps(PROFILE);scene['source_instances']=sum(len(v) for v in batches.values())
    scene['exact_4x4_source_instance_matrices']=True;scene['complete_game_level_restored']=False
    scene['blueprint_default_structure_instances']=len(assembly.get('supplemental_blueprint_instances',[]))
    note=bpy.data.texts.new('START_HERE_'+NAME+'PC轻量模型说明')
    note.write(NAME+' · PC 轻量贴图预览\n\n原始 PC 场景、具名网格和实例矩阵；没有混用手游几何。\n'
               '基础色256像素，法线128像素，地面256像素另含接缝边。\n'
               '选用原始较低细节 LOD，未使用方块替代建筑；重复物件以矩阵实例复用。\n'
               '实例分组使用 Geometry Nodes，可在集合中隐藏分类。1 Blender单位=1米。\n'
               '材质绑定有来源依据；复杂着色器为静态近似，并非完整游戏画面。\n'
               '当前为基础静态状态，不包含动态破坏、完整植被、碰撞和可玩逻辑。\n'
               'Blueprint补充版另恢复已核验的继承默认组件／未破坏主壳；不把远景层全部叠加。\n'
               '地形孔洞与源高度边界检查情况见本地图 terrain-recovery-report.json；未修改原始高度以掩盖差异。\n'
               '全部图片已打包。中键旋转，Shift+中键平移，滚轮缩放，Home全景。\n')
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':
                area.spaces.active.shading.type='SOLID';area.spaces.active.shading.color_type='TEXTURE'
    if not no_render:
        frame(scene,bounds,top=True);scene.render.filepath=str(EXPORT/'textured-top.png');bpy.ops.render.render(write_still=True)
        frame(scene,bounds);scene.render.filepath=str(EXPORT/'textured-overview.png');bpy.ops.render.render(write_still=True)
        architecture=[i for _,items in batches.items() for _,i in items if '/Building/' in i['asset']]
        centre=np.median([np.asarray(i['matrix_blender'])[:3,3] for i in architecture],axis=0)
        frame(scene,[(centre-[140,140,35]).tolist(),(centre+[140,140,65]).tolist()])
        scene.render.filepath=str(EXPORT/'textured-detail.png');bpy.ops.render.render(write_still=True)
    frame(scene,bounds);scene.render.filepath='//textured-overview.png'
    bpy.ops.wm.save_as_mainfile(filepath=str(target),compress=True)
    with target.open('rb') as handle:digest=hashlib.file_digest(handle,'sha256').hexdigest()
    report=dict(map=NAME,source_platform='PC',source_game_version=VERSION,profile=PROFILE,
                source_named_meshes=len(library['meshes']),visible_unique_meshes=len(shared),
                source_instances=len(assembly['instances']),visible_instances=sum(len(v) for v in batches.values()),
                compact_matrix_batches=len(batches),terrain_tiles=len(terrain),terrain_size_m=[terrain_report['width_m'],terrain_report['height_m']],
                terrain_preview_spacing_m=TERRAIN_STEP,terrain_source_spacing_m=1,
                source_vertices=library['vertices'],source_triangles=library['triangles'],
                packed_images=len(images),materials=len(mats),world_bounds_m=bounds,
                topology_omissions=omissions,constant_or_unresolved_materials=portable['constant_or_unresolved'],
                blueprint_default_structure_instances=len(assembly.get('supplemental_blueprint_instances',[])),
                source_lod_only=True,original_4x4_placements_preserved=True,geometry_nodes_instancing=True,
                native_terrain_holes_restored=terrain_report['terrain_holes_restored'],complete_game_level=False,
                files=[dict(file=target.name,bytes=target.stat().st_size,sha256=digest)])
    (EXPORT/'textured-build-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print('SKYLINE_BLEND_DONE',target.stat().st_size,'bytes',report['compact_matrix_batches'],'batches',flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--rebuild',action='store_true');p.add_argument('--no-render',action='store_true')
    args=p.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    build(args.rebuild,args.no_render)
