"""Assemble a self-contained PC Retrowar white model from validated sources.

Run with Blender --background --python scripts/build_pc_trench.py.
No existing delivered model is opened, edited or overwritten.
"""
import argparse
import collections
from contextlib import redirect_stdout
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))
from project_paths import PROJECT_ROOT, RESOURCES
from build_selected_map import array_mesh, build_terrain, camera, group

ROOT = RESOURCES / 'pc-1.101.37119.18/maps/trench'
SOURCE = ROOT / 'source-data'
OUT = ROOT / 'exports'


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def clean_faces(source):
    canonical = np.sort(source, axis=1)
    usable = np.all(canonical[:, 1:] != canonical[:, :-1], axis=1)
    source = source[usable]
    canonical = canonical[usable]
    _, first = np.unique(canonical, axis=0, return_index=True)
    first.sort()
    return source[first], dict(repeated_index_triangles=int(np.sum(~usable)), exact_duplicate_triangles=len(source)-len(first))


def build(rebuild=False, no_render=False, *, scene_only=False):
    OUT.mkdir(exist_ok=True)
    destination = OUT / 'trench-pc-white.blend'
    if not scene_only and (destination.exists() or (OUT / 'trench-pc-white.glb').exists()) and not rebuild:
        raise FileExistsError('Preserve delivered/user-edited files; explicit --rebuild required')
    assembly = json.loads((SOURCE / 'assembly-manifest.json').read_text('utf-8'))
    manifest = json.loads((SOURCE / 'mesh-manifest.json').read_text('utf-8'))
    if assembly['failures'] or manifest['failures']:
        raise ValueError('Resolve all mesh/placement failures before scene assembly')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    scene = bpy.context.scene
    scene.name = 'RETROWAR_PC_SOURCE_WHITE'
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 1
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 1200
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.view_settings.view_transform = 'Standard'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'MATERIAL'
    scene.display.shading.show_shadows = True
    scene.display.shading.show_cavity = True
    scene.display.shading.cavity_type = 'BOTH'
    scene.display.shading.background_type = 'WORLD'
    scene.world = bpy.data.worlds.new('PC white model inspection')
    scene.world.color = (.045, .055, .065)
    white = bpy.data.materials.new('PC native geometry - inspection white, not original material')
    white.diffuse_color = (.81, .82, .83, 1)
    ground_mat = bpy.data.materials.new('PC native heightfield - inspection grey')
    ground_mat.diffuse_color = (.43, .45, .46, 1)
    terrain, terrain_report = build_terrain(scene, SOURCE, ground_mat, 2)
    categories = {}
    hidden = group(scene, 'REFERENCE_MATERIAL_DECALS_AND_FAR_LOD_HIDDEN')
    hidden.hide_render = True
    hidden.hide_viewport = True
    for name in sorted(assembly['groups']):
        categories[name] = group(scene, '02_PC_' + name)
    by_id = {m['id']: m for m in manifest['meshes']}
    shared = {}
    mesh_omissions = {}
    visible, references, architecture = [], [], []
    for number, item in enumerate(assembly['instances'], 1):
        ident = item['mesh_id']
        is_visible = item['render_role'] == 'source_geometry'
        collection = categories[item['scene_group']] if is_visible else hidden
        name = item['asset'].rsplit('/', 1)[-1][:90] + '__' + item['id']
        if ident in shared:
            obj = bpy.data.objects.new(name, shared[ident])
            collection.objects.link(obj)
        else:
            info = by_id[ident]
            data = np.load(SOURCE / info['geometry'], allow_pickle=False)
            vertices, raw_faces = data['vertices'], data['faces']
            faces, omitted = clean_faces(raw_faces)
            obj = array_mesh(name, vertices, faces, collection, white)
            obj.data.name = item['asset'].rsplit('/', 1)[-1][:70] + '__' + ident
            # UVs remain available for later exact material recovery. No texture
            # or inferred material is added during this model extraction.
            uvs = data['uvs'][faces.ravel()].copy()
            layer = obj.data.uv_layers.new(name='SourceUV0')
            layer.data.foreach_set('uv', uvs.ravel())
            normals = data['normals']
            obj.data.polygons.foreach_set('use_smooth', np.ones(len(faces), bool))
            if len(normals):
                obj.data.normals_split_custom_set_from_vertices(normals)
            obj.data['source_mesh_id'] = ident
            obj.data['source_asset_path'] = item['asset']
            obj.data['packed_source_normals_applied'] = bool(len(normals))
            shared[ident] = obj.data
            if any(omitted.values()):
                mesh_omissions[ident] = dict(asset=item['asset'], **omitted)
        obj.matrix_world = Matrix(item['matrix_blender'])
        obj['source_instance_id'] = item['id']
        obj['source_mesh_id'] = ident
        obj['source_asset_path'] = item['asset']
        obj['source_package_path'] = item['package']
        obj['source_component_export'] = item['component']
        obj['source_native_instance'] = item['instance']
        obj['source_platform'] = 'PC'
        obj['render_role'] = item['render_role']
        obj['name_from_verified_pak_index'] = True
        (visible if is_visible else references).append(obj)
        lower = item['asset'].lower()
        if is_visible and any(word in lower for word in ('building', 'trenches', 'bridge')):
            architecture.append(obj)
        if number % 1000 == 0:
            print('PC_SCENE_OBJECTS', number, '/', len(assembly['instances']), flush=True)
    objects = terrain + visible
    bpy.context.view_layer.update()
    if scene_only:
        return scene
    overview, bounds = camera(scene, objects)
    if not no_render:
        scene.render.filepath = str(OUT / 'overview.png')
        bpy.ops.render.render(write_still=True)
        camera(scene, objects, top=True)
        scene.render.filepath = str(OUT / 'top.png')
        bpy.ops.render.render(write_still=True)
        # Inspection close-up around a genuine source building, not a staged
        # substitute. Restore all hidden states before saving/exporting.
        if architecture:
            candidates = [o for o in architecture if 'building' in o['source_asset_path'].lower()
                          and all(t not in o['source_asset_path'].lower() for t in ('tunnel', 'ground', 'window', 'roof'))]
            candidates = candidates or architecture
            centre = np.median([np.asarray(o.matrix_world)[:3, 3] for o in architecture], axis=0)
            focus = min(candidates, key=lambda o: np.linalg.norm(np.asarray(o.matrix_world)[:3, 3]-centre))
            focus_centre = np.asarray(focus.matrix_world)[:3, 3]
            local = [o for o in visible if np.linalg.norm(np.asarray(o.matrix_world)[:3, 3]-focus_centre) < 110]
            camera(scene, local)
            scene.render.filepath = str(OUT / 'architecture-detail.png')
            bpy.ops.render.render(write_still=True)
    # Linked mesh data is reused in glTF; repeated sandbags/rocks are not expanded
    # into separate vertex arrays, preserving original instance transforms.
    visible_set = set(objects)
    for obj in scene.objects:
        obj.select_set(obj in visible_set)
    bpy.context.view_layer.objects.active = objects[0]
    with (OUT / 'export-log.txt').open('w', encoding='utf-8') as log, redirect_stdout(log):
        bpy.ops.export_scene.gltf(filepath=str(OUT / 'trench-pc-white.glb'), export_format='GLB',
                              use_selection=True, use_active_scene=True, export_apply=False,
                              export_cameras=False, export_lights=False, export_yup=True,
                              export_extras=True)
    for obj in objects:
        obj.select_set(False)
    scene.camera = overview
    # Restore a map-wide comfortable orbit after the close-up rendering.
    camera(scene, objects)
    scene['source_platform'] = 'PC'
    scene['map_label'] = '堑壕战'
    scene['game_internal_map'] = 'Retrowar'
    scene['original_materials_restored'] = False
    scene['complete_game_level_restored'] = False
    scene['terrain_holes_restored'] = terrain_report['terrain_holes_restored']
    note = bpy.data.texts.new('START_HERE_堑壕战PC模型说明')
    note.write('堑壕战 · PC 原始资源白模\n\n'
               '数据来源：本机 PC 1.101.37119.18.19 安装资源；内部地图名 Retrowar。\n'
               '模型名来自校验过的 Pak 目录，摆放来自原始关卡组件与实例矩阵；未混用手游几何。\n'
               '保留最高可读取的原始渲染网格、UV0 和可校验的源法线；没有用方块替代建筑。\n'
               '原始地形约 2016×2016 米，完整 1 米采样保留在 source-data；查看版按 2 米取样。\n'
               '白色和灰色仅供几何检查，没有恢复原始贴图或材质。\n'
               '贴花平面与同位置的远景 LOD 在 REFERENCE 分组保留并隐藏，避免白色贴花遮挡/叠面。\n'
               '源高度所有共享边一致；1 个粗 LOD 的边界值有约 0.244 米差异，原始样本没有修平。\n'
               '原生地形孔洞数据尚未应用，部分隧道/洞口可能被地面遮挡。\n'
               '不包含动态事件、碰撞、完整植被与运行时蓝图，不是可玩游戏关卡。\n'
               '中键旋转，Shift+中键平移，滚轮缩放，Home 全景；可在集合中切换分组。\n')
    scene.render.filepath = '//overview.png'
    bpy.ops.wm.save_as_mainfile(filepath=str(destination), compress=True)
    report = dict(map='堑壕战', internal_map='Retrowar', source_platform='PC',
                  source_game_version='1.101.37119.18.19', blend=destination.name, glb='trench-pc-white.glb',
                  terrain_tiles=len(terrain), terrain_preview_spacing_m=2, terrain_source_spacing_m=1,
                  recovered_unique_meshes=len(shared), source_instances=len(assembly['instances']),
                  visible_source_instances=len(visible), hidden_reference_instances=len(references),
                  visible_mesh_objects=len(objects), mesh_triangles_instanced=sum(len(o.data.polygons) for o in visible),
                  terrain_triangles=sum(len(o.data.polygons) for o in terrain),
                  unique_mesh_triangles=sum(len(m.polygons) for m in shared.values()),
                  shared_mesh_data_preserved=True, world_bounds_m=bounds,
                  source_triangle_omissions=mesh_omissions, originals_preserved_in_source_data=True,
                  native_holes_restored=terrain_report['terrain_holes_restored'],
                  terrain_stored_bound_disagreements=len(terrain_report['nonhole_stored_bound_disagreements']),
                  textures_restored=False, complete_game_level=False, invented_geometry=False,
                  hidden_roles=dict(collections.Counter(i['render_role'] for i in assembly['instances'] if i['render_role'] != 'source_geometry')),
                  files=[])
    for path in (destination, OUT / 'trench-pc-white.glb'):
        with path.open('rb') as handle:
            digest = hashlib.file_digest(handle, 'sha256').hexdigest()
        report['files'].append(dict(relative_path=path.relative_to(PROJECT_ROOT).as_posix(),
                                    bytes=path.stat().st_size, sha256=digest))
    write_json(OUT / 'build-report.json', report)
    print('PC_TRENCH_BUILD_DONE', json.dumps({k: v for k, v in report.items() if k not in ('source_triangle_omissions', 'files')}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rebuild', action='store_true')
    parser.add_argument('--no-render', action='store_true')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    build(args.rebuild, args.no_render)
