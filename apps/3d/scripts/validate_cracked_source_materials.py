"""Reopen and check source geometry, material IDs, UVs, packing and GLB bounds."""
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np

BASE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(Path(__file__).resolve().parent))
from validate_cracked_detailed import read_vertices,read_faces,used_world_bounds

WHITE=BASE/'resources'/'exports-cracked-detailed-v2'
OUT=BASE/'resources'/'exports-cracked-source-materials'
WORK=BASE/'resources'/'cracked-material-work'


def main():
    report=json.loads((OUT/'source-material-build-report.json').read_text())
    lookup=json.loads((OUT/'source-material-lookup.json').read_text())
    infos={m['source']:m for m in json.loads((WHITE/'mesh-manifest.json').read_text())['meshes']}
    placements={r['id']:r for r in json.loads((WHITE/'assembly-manifest.json').read_text())['instances']}
    for name,digest in report['approved_white_sha256'].items():
        assert hashlib.sha256((WHITE/name).read_bytes()).hexdigest()==digest
    near=[o for o in bpy.context.scene.objects if o.get('placement_id')]
    assert len(near)==3243
    checked=set()
    unresolved=0
    max_matrix_error=0
    for obj in near:
        item=placements[obj['placement_id']]
        diff=float(np.max(np.abs(np.asarray(obj.matrix_world)-item['matrix_blender'])))
        assert diff<.001
        max_matrix_error=max(max_matrix_error,diff)
        if obj.data.name in checked:
            continue
        checked.add(obj.data.name)
        info=infos[obj['source_record']]
        source=np.load(WHITE/info['geometry'])
        assert np.array_equal(read_vertices(obj),source['vertices'])
        assert np.array_equal(read_faces(obj),source['faces'])
        attributes=np.load(WORK/'uv'/(info['id']+'.npz'))
        group=next(g for g in lookup['groups'] if obj['candidate_asset_path'].startswith(g['asset_prefix']))
        alpha=attributes['colors'][:,3].astype(np.int32)
        face_values=alpha[source['faces']]
        valid=np.all(face_values==face_values[:,:1],axis=1)&(face_values[:,0]<len(group['material_ids']))
        index=np.empty(len(obj.data.polygons),dtype=np.int32)
        obj.data.polygons.foreach_get('material_index',index)
        for i,mat in enumerate(obj.data.materials):
            mask=index==i
            if np.any(mask&valid):
                assert mat.get('source_material_group')==group['group']
                assert np.all(face_values[mask&valid,0]==mat['source_material_id'])
                assert not np.any(mask&~valid)
            elif np.any(mask):
                assert not np.any(mask&valid) and mat.get('source_material_id') is None
        unresolved+=int((~valid).sum())
        uv=attributes['uv'][:,0].copy()
        uv[:,1]=1-uv[:,1]
        vertex_indices=np.empty(len(obj.data.loops),dtype=np.int32)
        obj.data.loops.foreach_get('vertex_index',vertex_indices)
        values=np.empty((len(obj.data.loops),2),dtype=np.float32)
        obj.data.uv_layers['SOURCE_UV0'].uv.foreach_get('vector',values.ravel())
        assert np.array_equal(values,uv[vertex_indices])
    assert len(checked)==222 and unresolved==6
    packed=0
    for image in bpy.data.images:
        if image.name.startswith('SOURCE_BASECOLOR_') and image.users:
            assert image.packed_file is not None
            png=Path(image.filepath)
            assert hashlib.sha256(bytes(image.packed_file.data)).digest()==hashlib.sha256(png.read_bytes()).digest()
            packed+=1
    assert packed>=len(report['used_material_ids'])
    visible=[o for o in bpy.context.scene.objects if o.type=='MESH' and not any(c.hide_render for c in o.users_collection)]
    assert len(visible)==3347 and sum(len(o.data.polygons) for o in visible)==2930492
    expected={o.name:used_world_bounds(o) for o in visible}
    bpy.context.scene.render.filepath=str(OUT/'reopened-source-materials.png')
    bpy.ops.render.render(write_still=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(OUT/'cracked-source-body-materials.glb'))
    bpy.context.view_layer.update()
    imported=[o for o in bpy.context.scene.objects if o.type=='MESH']
    assert len(imported)==len(expected)
    max_bounds=0
    for obj in imported:
        delta=float(np.max(np.abs(used_world_bounds(obj)-expected[obj.name])))
        assert delta<.002,(obj.name,delta)
        max_bounds=max(max_bounds,delta)
    result={'blend_reopened':True,'unique_meshes_geometry_and_uv_source_exact':len(checked),
            'instance_transforms_checked':len(near),'max_transform_difference':max_matrix_error,
            'material_id_assignment_checked_every_face':True,'unresolved_source_material_faces_left_white':unresolved,
            'packed_source_images_verified':packed,'approved_white_blend_and_glb_hashes_unchanged':True,
            'visible_meshes':len(visible),'triangles':2930492,'glb_reimported':True,
            'max_glb_used_world_bounds_difference_m':max_bounds,'original_game_shader_complete':False}
    (OUT/'source-material-scene-validation.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps(result,indent=2),flush=True)


if __name__=='__main__':
    main()
