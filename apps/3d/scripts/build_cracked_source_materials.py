"""Apply source material IDs and decoded atlas rectangles to the approved scene.

No semantic wall/roof guesses. Unsupported groups keep the approved white
appearance. This reconstructs base colour, not the complete game shader.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np

BASE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(Path(__file__).resolve().parent))
from build_resource_white_models import camera_for
from build_cracked_detailed import detail_camera
from validate_cracked_detailed import read_vertices,read_faces

WHITE=BASE/'resources'/'exports-cracked-detailed-v2'
WORK=BASE/'resources'/'cracked-material-work'
OUT=BASE/'resources'/'exports-cracked-source-materials'


def make_material(group,material_id,path):
    image=bpy.data.images.load(str(path),check_existing=True)
    image.name=f'SOURCE_BASECOLOR_{group}_{material_id:03}'
    image.alpha_mode='NONE'
    image.pack()
    m=bpy.data.materials.new(f'SOURCE_GENEBATCH_{group}_ID_{material_id:03}')
    m.use_nodes=True
    m['source_material_id']=material_id
    m['source_material_group']=group
    m['binding_method']='Source vertex alpha -> group-specific lookup -> decoded colour atlas rectangle'
    m['full_original_shader_restored']=False
    m.node_tree.nodes.clear()
    shader=m.node_tree.nodes.new('ShaderNodeBsdfPrincipled')
    shader.name='Principled BSDF'
    shader.inputs['Roughness'].default_value=.85
    output=m.node_tree.nodes.new('ShaderNodeOutputMaterial')
    tex=m.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image=image
    tex.extension='REPEAT'
    tex.interpolation='Linear'
    m.node_tree.nodes.active=tex
    m.node_tree.links.new(tex.outputs['Color'],shader.inputs['Base Color'])
    m.node_tree.links.new(shader.outputs['BSDF'],output.inputs['Surface'])
    return m


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--rebuild',action='store_true')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    destination=OUT/'cracked-source-body-materials.blend'
    if destination.exists() and not args.rebuild:
        raise FileExistsError('Refusing to overwrite the source-material project; preserve manual edits first')
    assert Path(bpy.data.filepath)==WHITE/'cracked-complete-buildings-v2.blend'
    white_hashes={name:hashlib.sha256((WHITE/name).read_bytes()).hexdigest() for name in ('cracked-complete-buildings-v2.blend','cracked-complete-buildings-v2.glb')}
    scene=bpy.context.scene
    scene.name='CRACKED_SOURCE_MATERIAL_IDS_BASECOLOR'
    lookup=json.loads((OUT/'source-material-lookup.json').read_text())
    textures={(r['group'],r['material_id']):r for r in lookup['textures'] if r['slot']==0}
    materials={key:make_material(key[0],key[1],OUT/r['path']) for key,r in textures.items()}
    infos={m['source']:m for m in json.loads((WHITE/'mesh-manifest.json').read_text())['meshes']}
    placements={r['id']:r for r in json.loads((WHITE/'assembly-manifest.json').read_text())['instances']}
    near=[o for o in scene.objects if o.get('placement_id')]
    assert len(near)==3243
    mesh_reports={}
    mapped=[]
    unmatched=[]
    id_triangles=collections.Counter()
    for obj in near:
        item=placements[obj['placement_id']]
        assert np.max(np.abs(np.asarray(obj.matrix_world)-item['matrix_blender']))<.001
        info=infos[obj['source_record']]
        if obj.data.name not in mesh_reports:
            geometry=np.load(WHITE/info['geometry'])
            assert np.array_equal(read_vertices(obj),geometry['vertices'])
            assert np.array_equal(read_faces(obj),geometry['faces'])
            source=np.load(WORK/'uv'/(info['id']+'.npz'))
            colors=source['colors']
            group=next((g for g in lookup['groups'] if obj['candidate_asset_path'].startswith(g['asset_prefix'])),None)
            valid=np.zeros(len(geometry['faces']),dtype=bool)
            if group and len(colors):
                alpha=colors[:,3].astype(np.int32)
                face_values=alpha[geometry['faces']]
                face_ids=face_values[:,0]
                valid=np.all(face_values==face_values[:,:1],axis=1)&(face_ids<len(group['material_ids']))
            mapped_any=bool(np.any(valid))
            if mapped_any:
                used=np.unique(face_ids[valid])
                mapping=np.full(256,-1,dtype=np.int32)
                white_material=obj.data.materials[0]
                obj.data.materials.clear()
                for i,material_id in enumerate(used):
                    obj.data.materials.append(materials[(group['group'],int(material_id))])
                    mapping[material_id]=i
                    id_triangles[f"{group['group']}:{material_id}"]+=int(np.sum(valid&(face_ids==material_id)))
                values=np.zeros(len(face_ids),dtype=np.int32)
                values[valid]=mapping[face_ids[valid]]
                if np.any(~valid):
                    values[~valid]=len(used)
                    obj.data.materials.append(white_material)
                obj.data.polygons.foreach_set('material_index',values)
                uv=source['uv'][:,0].copy()
                assert np.isfinite(uv).all()
                uv[:,1]=1-uv[:,1]
                layer=obj.data.uv_layers.new(name='SOURCE_UV0')
                indices=np.empty(len(obj.data.loops),dtype=np.int32)
                obj.data.loops.foreach_get('vertex_index',indices)
                layer.uv.foreach_set('vector',uv[indices].ravel())
                a=obj.data.attributes.new('genebatch_source_material_id','INT','POINT')
                a.data.foreach_set('value',alpha)
            mesh_reports[obj.data.name]={'mesh_id':info['id'],'mapped':mapped_any,'fully_mapped':bool(np.all(valid)),
                                        'mapped_triangles':int(valid.sum()),'unresolved_triangles':int((~valid).sum()),
                                        'group':group['group'] if group else None,
                                        'material_ids':used.astype(int).tolist() if mapped_any else [],
                                        'vertices':len(obj.data.vertices),'triangles':len(obj.data.polygons)}
        mapped_here=mesh_reports[obj.data.name]['mapped']
        obj['source_material_lookup_applied']=mapped_here
        obj['material_scope']='Original indexed base-colour reconstruction; full game shader not restored' if mapped_here else 'Unresolved group; kept approved white material'
        (mapped if mapped_here else unmatched).append(obj)
    visible=[o for o in scene.objects if o.type=='MESH' and not any(c.hide_render for c in o.users_collection)]
    assert len(visible)==3347
    assert sum(len(o.data.polygons) for o in visible)==2930492
    scene.render.engine='BLENDER_WORKBENCH'
    scene.display.shading.color_type='TEXTURE'
    scene.display.shading.show_cavity=True
    scene.render.resolution_x=1600
    scene.render.resolution_y=1200
    scene.render.resolution_percentage=100
    for record,label in ((969,'central-source-materials'),(1163,'hotel-source-materials'),(1098,'office-source-materials')):
        obj=next(o for o in mapped if o['source_record'].startswith(f'record-{record:05}-'))
        detail_camera(scene,obj)
        scene.render.filepath=str(OUT/(label+'.png'))
        bpy.ops.render.render(write_still=True)
    camera_for(scene,[o for o in near if o['sublevel']=='warehouse'])
    scene.render.filepath=str(OUT/'warehouse-source-materials.png')
    bpy.ops.render.render(write_still=True)
    buildings=[o for o in near if o.get('category') in ('named_building','merged_building')]
    camera_for(scene,buildings)
    scene.render.filepath=str(OUT/'city-source-materials.png')
    bpy.ops.render.render(write_still=True)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type=='VIEW_3D':
                area.spaces.active.shading.type='SOLID'
                area.spaces.active.shading.color_type='TEXTURE'
    for obj in scene.objects:
        obj.select_set(obj in visible)
    bpy.context.view_layer.objects.active=buildings[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT/'cracked-source-body-materials.glb'),export_format='GLB',
                             use_selection=True,use_active_scene=True,export_apply=False,
                             export_cameras=False,export_lights=False,export_yup=True)
    for obj in scene.objects:
        obj.select_set(False)
    text=bpy.data.texts.new('START_HERE_原始编号基础色恢复范围')
    text.write('本版按源顶点Alpha编号、源材质参数表及解码图集恢复基础色，不使用墙体/屋顶分类猜贴图。\n'
               '主城区/辅助建筑/仓库三组编号表共182项，图集矩形结构和源字节已复核；资源名关联为交叉核对，不是解密目录。\n'
               '仅恢复匹配的基础色贴图；原始法线/粗糙度/透明/分层效果未完整恢复，光照仍为检查用。\n'
               '不能匹配的面（例如部分桥梁的255编号）保持白模，不擅自把未知材质套进去。\n'
               '原始几何、变换与已确认白模文件保持不变；纹理已打包，不需游戏安装环境。\n')
    scene['original_shader_fully_restored']=False
    bpy.context.preferences.filepaths.save_version=0
    bpy.ops.wm.save_as_mainfile(filepath=str(destination))
    for name,digest in white_hashes.items():
        assert hashlib.sha256((WHITE/name).read_bytes()).hexdigest()==digest
    unresolved_buildings=[{'id':o['placement_id'],'asset':o['candidate_asset_path'],'source':o['source_record']} for o in unmatched if o in buildings]
    partial_buildings=[{'id':o['placement_id'],'asset':o['candidate_asset_path'],
                        'unresolved_triangles':mesh_reports[o.data.name]['unresolved_triangles']} for o in mapped if o in buildings and not mesh_reports[o.data.name]['fully_mapped']]
    result={'mapped_instances':len(mapped),'unresolved_instances':len(unmatched),'unique_mapped_meshes':sum(r['mapped'] for r in mesh_reports.values()),
            'building_instances':len(buildings),'mapped_building_instances':sum(o in buildings for o in mapped),
            'fully_mapped_building_instances':sum(o in buildings and mesh_reports[o.data.name]['fully_mapped'] for o in mapped),
            'partially_mapped_buildings':partial_buildings,'unresolved_buildings':unresolved_buildings,'visible_mesh_objects':len(visible),'triangles':2930492,
            'used_material_ids':sorted(id_triangles),'unique_mesh_triangles_by_material_id':dict(id_triangles),
            'mesh_reports':mesh_reports,'approved_white_sha256':white_hashes,
            'material_selection_method':'Source vertex material ID and decoded parameter rectangles; no wall/roof semantic guesses',
            'atlas_association_method':'Declared dimensions, bounded atlas group, matching colour/normal features and representative render cross-check',
            'full_original_shader_restored':False,'geometry_and_placements_unchanged':True}
    (OUT/'source-material-build-report.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ('mesh_reports','unique_mesh_triangles_by_material_id')},indent=2),flush=True)


if __name__=='__main__':
    main()
