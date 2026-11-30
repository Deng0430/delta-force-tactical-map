"""Add recovered static ground base colour to a copy of the textured scene.

Run in background Blender with cracked-source-body-materials.blend loaded.
The original building-textured project and approved white model are untouched.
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
from build_resource_white_models import camera_for
from build_cracked_detailed import detail_camera

OUT = BASE / 'resources/exports-cracked-source-materials'
GROUND = OUT / 'ground'
SOURCE = OUT / 'cracked-source-body-materials.blend'
WHITE = BASE / 'resources/exports-cracked-detailed-v2'


def visible_meshes():
    return [o for o in bpy.context.scene.objects if o.type == 'MESH'
            and not any(c.hide_render for c in o.users_collection)]


def mesh_digest(mesh):
    digest = hashlib.sha256()
    for seq, name, dtype, components in ((mesh.vertices, 'co', np.float32, 3),
                                         (mesh.loops, 'vertex_index', np.int32, 1),
                                         (mesh.polygons, 'loop_start', np.int32, 1),
                                         (mesh.polygons, 'loop_total', np.int32, 1)):
        array = np.empty(len(seq) * components, dtype)
        seq.foreach_get(name, array)
        digest.update(array.tobytes())
    return digest.hexdigest()


def building_material_digest(mesh):
    digest = hashlib.sha256()
    indices = np.empty(len(mesh.polygons), np.int32)
    mesh.polygons.foreach_get('material_index', indices)
    digest.update(indices.tobytes())
    digest.update(json.dumps([m.name for m in mesh.materials]).encode())
    for layer in mesh.uv_layers:
        values = np.empty(len(mesh.loops) * 2, np.float32)
        layer.uv.foreach_get('vector', values)
        digest.update(layer.name.encode())
        digest.update(values.tobytes())
    return digest.hexdigest()


def material(path, x, y):
    image = bpy.data.images.load(str(path), check_existing=True)
    image.name = f'SOURCE_GROUND_BASECOLOR_{x:04}_{y:04}'
    image.alpha_mode = 'NONE'
    image.pack()
    mat = bpy.data.materials.new(f'SOURCE_GROUND_TILE_{x:04}_{y:04}')
    mat.use_nodes = True
    mat['source_scope'] = 'Recovered 8-layer source textures and clipmap material-ID distribution; static inspection bake'
    mat['original_game_shader_fully_restored'] = False
    mat.node_tree.nodes.clear()
    output = mat.node_tree.nodes.new('ShaderNodeOutputMaterial')
    shader = mat.node_tree.nodes.new('ShaderNodeBsdfPrincipled')
    shader.inputs['Roughness'].default_value = .9
    tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image = image
    tex.extension = 'EXTEND'
    tex.interpolation = 'Linear'
    mat.node_tree.links.new(tex.outputs['Color'], shader.inputs['Base Color'])
    mat.node_tree.links.new(shader.outputs['BSDF'], output.inputs['Surface'])
    mat.node_tree.nodes.active = tex
    return mat


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--rebuild', action='store_true')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    destination = OUT / 'cracked-source-ground-materials.blend'
    if destination.exists() and not args.rebuild:
        raise FileExistsError('Preserve existing scene edits; output already exists')
    assert Path(bpy.data.filepath) == SOURCE
    protected = [SOURCE, OUT / 'cracked-source-body-materials.glb',
                 WHITE / 'cracked-complete-buildings-v2.blend', WHITE / 'cracked-complete-buildings-v2.glb']
    hashes = {str(p.relative_to(BASE)): hashlib.sha256(p.read_bytes()).hexdigest() for p in protected}
    bake = json.loads((GROUND / 'ground-bake-report.json').read_text())
    tiles = {(t['x'], t['y']): t for t in bake['tiles']}
    scene = bpy.context.scene
    objects = visible_meshes()
    assert len(objects) == 3347
    fingerprint = {o.name: dict(mesh_name=o.data.name,
                                matrix=np.asarray(o.matrix_world).tolist()) for o in objects}
    original_meshes = {o.data.name: mesh_digest(o.data) for o in objects}
    near_meshes = {o.data.name: building_material_digest(o.data) for o in objects if o.get('placement_id')}
    ground = [o for o in objects if o.get('terrain_source')]
    assert len(ground) == len(tiles) == 64
    for obj in ground:
        x, y = map(int, obj['source_grid_origin_xy'])
        tile = tiles[x, y]
        path = GROUND / tile['png']
        assert hashlib.sha256(path.read_bytes()).hexdigest() == tile['png_sha256']
        obj.data.materials.clear()
        obj.data.materials.append(material(path, x, y))
        positions = np.empty((len(obj.data.vertices), 3), np.float32)
        obj.data.vertices.foreach_get('co', positions.ravel())
        uv = np.empty((len(positions), 2), np.float32)
        uv[:, 0] = ((positions[:, 0] - x) / tile['metres'] * tile['inner_pixels'] + tile['gutter']) / tile['pixels']
        uv[:, 1] = 1 - (((2016 - positions[:, 1]) - y) / tile['metres'] * tile['inner_pixels'] + tile['gutter']) / tile['pixels']
        indices = np.empty(len(obj.data.loops), np.int32)
        obj.data.loops.foreach_get('vertex_index', indices)
        layer = obj.data.uv_layers.new(name='SOURCE_GROUND_BAKE')
        layer.uv.foreach_set('vector', uv[indices].ravel())
        obj['source_ground_basecolour_applied'] = True
        obj['source_ground_shader_exact'] = False
    for obj in objects:
        assert mesh_digest(obj.data) == original_meshes[obj.data.name]
        assert np.array_equal(np.asarray(obj.matrix_world), fingerprint[obj.name]['matrix'])
        if obj.get('placement_id'):
            assert building_material_digest(obj.data) == near_meshes[obj.data.name]
    scene.name = 'CRACKED_BUILDINGS_AND_GROUND_BASECOLOR'
    scene['ground_source_layers'] = 8
    scene['ground_shader_is_static_inspection_reconstruction'] = True
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.color_type = 'TEXTURE'
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 1200
    near = [o for o in objects if o.get('placement_id')]
    buildings = [o for o in near if o.get('category') in ('named_building', 'merged_building')]
    for record, label in ((969, 'central-ground-materials'), (1163, 'hotel-ground-materials')):
        obj = next(o for o in near if o['source_record'].startswith(f'record-{record:05}-'))
        detail_camera(scene, obj)
        scene.render.filepath = str(OUT / f'{label}.png')
        bpy.ops.render.render(write_still=True)
    camera_for(scene, ground, top=True)
    scene.render.filepath = str(OUT / 'terrain-ground-materials-top.png')
    bpy.ops.render.render(write_still=True)
    camera_for(scene, buildings)
    scene.render.filepath = str(OUT / 'city-ground-materials.png')
    bpy.ops.render.render(write_still=True)
    for obj in scene.objects:
        obj.select_set(obj in objects)
    bpy.context.view_layer.objects.active = buildings[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT / 'cracked-source-ground-materials.glb'),
                             export_format='GLB', use_selection=True, use_active_scene=True,
                             export_apply=False, export_cameras=False, export_lights=False, export_yup=True)
    for obj in scene.objects:
        obj.select_set(False)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                area.spaces.active.shading.type = 'SOLID'
                area.spaces.active.shading.color_type = 'TEXTURE'
    text = bpy.data.texts.new('START_HERE_地面与建筑基础色')
    text.write('地面已接入源地表8层贴图与源clipmap分布，64个地形分块共用连续世界坐标，边缘留有接缝保护。\n'
               '建筑、地形高程、物体位置、建筑UV和贴图保持不变；原工程及批准白模未覆盖。\n'
               '地面是静态基础色检查烘焙：3位权重按UNORM3解释，源TillingParameter按次/米解释。\n'
               '上述shader约定尚未与游戏实际渲染独立验证；随机铺贴、距离切换、法线、湿润/高度混合等未完整还原。\n'
               '岩石背景仍为原来的灰白低细节模型，不代表完整游戏关卡。纹理已内嵌，不需要游戏运行环境。\n')
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(destination))
    for path, digest in hashes.items():
        assert hashlib.sha256(legacy_path(path).read_bytes()).hexdigest() == digest
    result = dict(ground_tiles=len(ground), ground_source_layers=8,
                  visible_mesh_objects=len(objects), triangles=sum(len(o.data.polygons) for o in objects),
                  protected_source_sha256=hashes, unique_mesh_geometry_sha256=original_meshes,
                  source_building_material_uv_sha256=near_meshes,
                  source_objects=fingerprint, geometry_and_transforms_unchanged=True,
                  buildings_materials_and_uvs_unchanged=True, ground_texture_images=64,
                  ground_is_static_basecolour=True, full_original_game_shader_restored=False)
    (OUT / 'ground-scene-build-report.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print('GROUND SCENE COMPLETE', len(ground), 'tiles;', len(objects), 'objects', flush=True)


if __name__ == '__main__':
    main()
