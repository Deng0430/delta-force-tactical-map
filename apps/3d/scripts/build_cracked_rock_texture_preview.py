"""Apply SOURCE rock-texture candidates as an explicitly INFERRED preview.

The user approved a separate inferred-matching preview. This does NOT restore
the encrypted mesh->material index. It preserves the confirmed scene and only
changes material slots in a new saved project. No fabricated textures are used.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from project_paths import legacy_path
from build_cracked_ground_materials import mesh_digest, building_material_digest
from build_resource_white_models import camera_for
from replace_cracked_rocks import visible_meshes
from validate_cracked_detailed import used_world_bounds

OUT = BASE / 'resources/exports-cracked-source-materials'
WORK = BASE / 'resources/cracked-rock-material-work'
SOURCE = OUT / 'cracked-source-fine-rocks.blend'

# Visual/UV inspection hypotheses, NOT recovered original material bindings.
# Mapping remains editable, and the authoritative white-rock scene is untouched.
BINDINGS = {
    'record-01290-041694735': (607, 'Big_Rock_30', 'dark fissured rock candidate'),
    'record-01293-041762100': (604, 'Big_Rock_31', 'sandy gravel candidate'),
    'record-01296-041791261': (595, 'Big_Rock_32', 'weathered sandstone candidate'),
    'record-01299-041848319': (613, 'Big_Rock_36', 'fine sandy rock candidate'),
    'record-01302-041915413': (592, 'Cliff_17', 'layered cliff candidate'),
    'record-01305-041968343': (598, 'Cliff_18', 'stratified rock candidate'),
    'record-01308-042038314': (610, 'Flat_Rock_04_QL', 'flat sandstone candidate'),
    'record-01311-042111091': (601, 'Large_Cliff_32', 'eroded sandy cliff candidate'),
}


def uv_digest(mesh):
    digest = hashlib.sha256()
    for layer in mesh.uv_layers:
        values = np.empty(len(mesh.loops) * 2, np.float32)
        layer.uv.foreach_get('vector', values)
        digest.update(layer.name.encode())
        digest.update(values.tobytes())
    return digest.hexdigest()


def make_material(record, label, path):
    image = bpy.data.images.load(str(path), check_existing=True)
    image.name = f'ROCK_PREVIEW_SOURCE_{record:05}'
    image.alpha_mode = 'NONE'
    image.pack()
    mat = bpy.data.materials.new(f'INFERRED_ROCK_PREVIEW_{label}_SOURCE_{record:05}')
    mat.use_nodes = True
    mat['original_material_binding_verified'] = False
    mat['binding_scope'] = 'User-approved inferred candidate match; not restored source material index'
    mat['source_texture_record'] = record
    mat['roughness_scope'] = 'Inspection default 0.9; not recovered game roughness'
    mat.node_tree.nodes.clear()
    uv = mat.node_tree.nodes.new('ShaderNodeUVMap')
    uv.uv_map = 'SOURCE_UV0'
    tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image = image
    tex.extension = 'REPEAT'
    tex.interpolation = 'Linear'
    shader = mat.node_tree.nodes.new('ShaderNodeBsdfPrincipled')
    shader.inputs['Roughness'].default_value = .9
    output = mat.node_tree.nodes.new('ShaderNodeOutputMaterial')
    mat.node_tree.links.new(uv.outputs['UV'], tex.inputs['Vector'])
    mat.node_tree.links.new(tex.outputs['Color'], shader.inputs['Base Color'])
    mat.node_tree.links.new(shader.outputs['BSDF'], output.inputs['Surface'])
    mat.node_tree.nodes.active = tex
    return mat


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--rebuild', action='store_true')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    destination = OUT / 'cracked-rock-texture-preview.blend'
    if destination.exists() and not args.rebuild:
        raise FileExistsError('Do not overwrite an existing preview with possible manual edits')
    assert Path(bpy.data.filepath) == SOURCE
    previous = json.loads((OUT / 'rock-replacement-build-report.json').read_text())
    protected = dict(previous['source_projects_sha256'])
    for path in (SOURCE, OUT / 'cracked-source-fine-rocks.glb'):
        protected[str(path.relative_to(BASE))] = hashlib.sha256(path.read_bytes()).hexdigest()
    candidate_report = json.loads((WORK / 'rock-candidate-inspection.json').read_text())
    textures = {int(t['source'].split('-')[1]): t for t in candidate_report['textures']}
    objects = visible_meshes()
    assert len(objects) == 3810
    rocks = [o for o in objects if o.get('rock_placement_id')]
    assert len(rocks) == 503
    snapshot = {o.name: dict(mesh_name=o.data.name, geometry_sha256=mesh_digest(o.data),
                             uv_sha256=uv_digest(o.data), matrix=np.array(o.matrix_world).tolist(),
                             material_uv_sha256=building_material_digest(o.data) if not o.get('rock_placement_id') else None)
                for o in objects}
    used = set()
    definitions = []
    for obj in rocks:
        mesh_id = obj['source_mesh_id']
        record, label, note = BINDINGS[mesh_id]
        if mesh_id not in used:
            info = textures[record]
            path = WORK / info['relative_png']
            assert path.is_file()
            obj.data.materials.clear()
            obj.data.materials.append(make_material(record, label, path))
            definitions.append(dict(mesh_id=mesh_id, source_texture_record=record, label=label,
                                    source_candidate_note=note, original_binding_confirmed=False,
                                    image=str(path.relative_to(BASE)), png_sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                                    source_sha256=info['source_sha256'], source_record=info['source'],
                                    decoded_size=info['decoded_size'], declared_size=[info['width'], info['height']]))
            used.add(mesh_id)
        obj['rock_texture_scope'] = 'INFERRED_MATCH_PREVIEW_ONLY'
        obj['rock_source_texture_candidate'] = record
        obj['rock_material_restored'] = False
    assert len(used) == 8
    for obj in objects:
        saved = snapshot[obj.name]
        assert mesh_digest(obj.data) == saved['geometry_sha256']
        assert uv_digest(obj.data) == saved['uv_sha256']
        assert np.array_equal(np.array(obj.matrix_world), saved['matrix'])
        if not obj.get('rock_placement_id'):
            assert building_material_digest(obj.data) == saved['material_uv_sha256']
    scene = bpy.context.scene
    scene.name = 'PREVIEW_INFERRED_ROCK_TEXTURE_MATCHING'
    scene['rock_texture_matching_is_inferred'] = True
    scene['original_rock_material_index_restored'] = False
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.color_type = 'TEXTURE'
    scene.render.filepath = str(OUT / 'city-rock-texture-preview.png')
    bpy.ops.render.render(write_still=True)
    buildings = [o for o in objects if o.get('category') in ('named_building', 'merged_building')]
    centre = np.mean([used_world_bounds(o).mean(axis=0) for o in buildings], axis=0)
    large = sorted(rocks, key=lambda o: np.linalg.norm(used_world_bounds(o)[1] - used_world_bounds(o)[0]), reverse=True)
    candidate = min(large[:150], key=lambda o: np.linalg.norm(used_world_bounds(o).mean(axis=0) - centre))
    point = used_world_bounds(candidate).mean(axis=0)
    cluster = [o for o in rocks if np.linalg.norm(used_world_bounds(o).mean(axis=0)[:2] - point[:2]) < 55]
    camera_for(scene, cluster)
    scene.render.filepath = str(OUT / 'rock-cluster-texture-preview.png')
    bpy.ops.render.render(write_still=True)
    camera_for(scene, buildings)
    for obj in scene.objects:
        obj.select_set(obj in objects)
    bpy.context.view_layer.objects.active = buildings[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT / 'cracked-rock-texture-preview.glb'), export_format='GLB',
                             use_selection=True, use_active_scene=True, export_apply=False,
                             export_cameras=False, export_lights=False, export_yup=True)
    for obj in scene.objects:
        obj.select_set(False)
    text = bpy.data.texts.new('START_HERE_岩石贴图推定匹配预览_并非原材质索引恢复')
    text.write('这是用户同意制作的推定匹配预览，不是恢复原版模型到材质的直接索引。\n'
               '使用本地明文资源中解码的8张岩石候选基础色，以及已恢复的源UV0；未凭空生成纹理。\n'
               '8种岩石到纹理的对应仅按外观和UV查看推定，未获加密资源头的原始材质引用证明。\n'
               '所有503个岩石、建筑、地面几何和位置不变。原白色岩石工程及其打开入口保持不变。\n'
               '法线/NRMA和细节层仅作为候选被解码，未连接；原版混合、着色器、色调、铺贴尺度未完整恢复。\n'
               '17个小岩石的旧代理表面对应限制沿用前一版；本次贴图未改动其源坐标。\n')
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(destination))
    for path, digest in protected.items():
        assert hashlib.sha256(legacy_path(path).read_bytes()).hexdigest() == digest
    result = dict(preview_only=True, user_approved_inferred_matching=True, original_material_index_restored=False,
                  rock_instances_textured=503, rock_meshes_textured=8, bindings=definitions,
                  source_objects=snapshot, protected_projects_sha256=protected,
                  visible_mesh_objects=3810, triangles=sum(len(o.data.polygons) for o in objects),
                  geometry_uv_and_transforms_unchanged=True, buildings_and_ground_materials_unchanged=True,
                  normal_and_detail_layers_connected=False)
    (OUT / 'rock-texture-preview-build-report.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print('INFERRED ROCK TEXTURE PREVIEW COMPLETE', len(rocks), 'instances;', len(used), 'meshes', flush=True)


if __name__ == '__main__':
    main()
