"""Run with Blender --background; create a transparent, inspectable mesh sample."""
import argparse
import json
import math
from pathlib import Path
import sys

import bpy
from mathutils import Vector
import numpy as np


ROOT = Path(__file__).resolve().parents[1] / 'resources' / 'cracked-source-data'
MANIFEST = json.loads((ROOT / 'mesh-manifest.json').read_text(encoding='utf-8'))
BY_ID = {m['id']: m for m in MANIFEST['meshes']}
AUDIT = json.loads((ROOT.parent / 'backup-20261109111225' / 'plain-chunk82' / 'hlod-layout-audit.json').read_text(encoding='utf-8'))
ASSOCIATIONS = {a['id']: a for a in AUDIT['associations']}


def build_mesh(info, collection, material):
    arrays = np.load(ROOT / info['geometry'], allow_pickle=False)
    vertices, faces = arrays['vertices'], arrays['faces']
    mesh = bpy.data.meshes.new(info['id'])
    mesh.from_pydata(vertices.tolist(), [], faces.tolist())
    if mesh.validate(verbose=False):
        raise ValueError('Blender had to repair a supposedly validated mesh')
    mesh.update()
    obj = bpy.data.objects.new(info['id'], mesh)
    collection.objects.link(obj)
    obj.data.materials.append(material)
    obj['source_record'] = info['source']
    obj['source_buffer_offset'] = info['buffer_offset']
    obj['source_geometry_sha256'] = info['geometry_sha256']
    obj['asset_name_unknown'] = True
    obj['original_actor_transform_unverified'] = True
    obj['coordinates'] = 'Engine centimetres -> metres, Y reflected; triangle winding reversed.'
    if info['id'] in ASSOCIATIONS:
        association = ASSOCIATIONS[info['id']]
        obj['candidate_asset_path'] = association['candidate_asset_path']
        obj['asset_name_evidence'] = association['evidence']
        obj['name_recovered_from_decrypted_index'] = False
        obj.name = association['candidate_asset_path'].rsplit('/', 1)[-1] + '__' + info['id'].split('-')[1]
    return obj


def camera_for(scene, objects, top=False):
    points = [obj.matrix_world @ Vector(corner) for obj in objects for corner in obj.bound_box]
    low = Vector([min(p[i] for p in points) for i in range(3)])
    high = Vector([max(p[i] for p in points) for i in range(3)])
    center = (low + high) / 2
    span = max(high.x - low.x, high.y - low.y, high.z - low.z)
    camera_data = bpy.data.cameras.new('Inspection camera')
    camera = bpy.data.objects.new('Inspection camera', camera_data)
    scene.collection.objects.link(camera)
    camera_data.type = 'ORTHO'
    camera_data.clip_end = max(10000, span * 20)
    direction = Vector((0, 0, 1)) if top else Vector((0.75, -0.95, 1.15)).normalized()
    camera.location = center + direction * span * 2
    camera.rotation_euler = (center - camera.location).to_track_quat('-Z', 'Y').to_euler()
    basis = camera.rotation_euler.to_matrix().transposed()
    projected = [basis @ (p - center) for p in points]
    xspan = max(p.x for p in projected) - min(p.x for p in projected)
    yspan = max(p.y for p in projected) - min(p.y for p in projected)
    camera_data.ortho_scale = max(xspan, yspan * scene.render.resolution_x / scene.render.resolution_y) * 1.12
    scene.camera = camera
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                region = area.spaces.active.region_3d
                region.view_location = center
                region.view_distance = span * 1.3
                region.view_rotation = camera.rotation_euler.to_quaternion()
    return low, high


def configure(scene):
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 1
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 1200
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    shade = scene.display.shading
    shade.light = 'STUDIO'
    shade.color_type = 'MATERIAL'
    shade.show_shadows = True
    shade.show_cavity = True
    shade.cavity_type = 'BOTH'
    shade.curvature_ridge_factor = 1.2
    shade.curvature_valley_factor = 1.0
    shade.background_type = 'WORLD'
    scene.world = bpy.data.worlds.new(scene.name + ' world')
    scene.world.color = (0.055, 0.065, 0.08)
    scene.view_settings.view_transform = 'Standard'


def export_scene(scene, objects, basename):
    bpy.context.window.scene = scene
    for obj in scene.objects:
        obj.select_set(False)
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.export_scene.gltf(filepath=str(ROOT / (basename + '.glb')), export_format='GLB',
                              use_selection=True, use_active_scene=True, export_apply=False, export_cameras=False,
                              export_lights=False, export_yup=True)
    scene.render.filepath = str(ROOT / (basename + '.png'))
    bpy.ops.render.render(write_still=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--rebuild', action='store_true')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    destination = ROOT / 'cracked-resource-white-models.blend'
    if destination.exists() and not args.rebuild:
        raise FileExistsError('Use --rebuild only for this task-generated file; preserve user edits first')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    material = bpy.data.materials.new('Plain white - no game textures')
    material.diffuse_color = (0.8, 0.82, 0.85, 1)
    gallery = bpy.context.scene
    gallery.name = '01_GALLERY_NOT_ORIGINAL_PLACEMENT'
    configure(gallery)
    gallery_objects = []
    for number, name in enumerate(MANIFEST['gallery']):
        info = BY_ID[name]
        obj = build_mesh(info, gallery.collection, material)
        low, high = np.array(info['bounds_min_m']), np.array(info['bounds_max_m'])
        center = (low + high) / 2
        obj.location = (number % 6 * 190 - center[0], number // 6 * 190 - center[1], -low[2])
        obj['presentation_only_translation'] = True
        gallery_objects.append(obj)
    bpy.context.view_layer.update()
    camera_for(gallery, gallery_objects)
    export_scene(gallery, gallery_objects, 'mesh-gallery')

    candidate = bpy.data.scenes.new('02_CRACKED_LOW_DETAIL_HLOD')
    bpy.context.window.scene = candidate
    configure(candidate)
    main_ids = [name for name in MANIFEST['baked_layout_candidates'] if ASSOCIATIONS[name]['group'] == '/Game/Maps/BuildMaps/Cracked']
    world_objects = [build_mesh(BY_ID[name], candidate.collection, material) for name in main_ids]
    mode_variants = {}
    for name in MANIFEST['baked_layout_candidates']:
        if name in main_ids:
            continue
        group = ASSOCIATIONS[name]['group'].rsplit('/', 1)[-1]
        if group not in mode_variants:
            collection = bpy.data.collections.new('OPTIONAL_' + group)
            candidate.collection.children.link(collection)
            collection.hide_render = True
            collection.hide_viewport = True
            mode_variants[group] = collection
        obj = build_mesh(BY_ID[name], mode_variants[group], material)
        obj['optional_mode_variant_not_enabled'] = True
    bpy.context.view_layer.update()
    camera_for(candidate, world_objects)
    export_scene(candidate, world_objects, 'raw-coordinate-fragments')
    camera_for(candidate, world_objects, top=True)
    candidate.render.filepath = str(ROOT / 'raw-coordinate-top.png')
    bpy.ops.render.render(write_still=True)

    text = bpy.data.texts.new('START_HERE_重要说明')
    text.write('这些是用户手机备份中未加密的真实网格，不是按视频手工搭建的替代模型。\n'
               '场景01是为了检查形状而排列的网格展台，不是原始地图。\n'
               '场景02是56个烬区主地图HLOD低细节网格，保留原始顶点坐标；关卡组件未存额外变换。\n'
               '另5个模式变体单独分组且默认关闭，避免不同时态的内容混在一起。\n'
               'HLOD名称根据999个明文路径的排序、组内数量和61个网格的128m分区坐标交叉推定；没有解密目录索引。\n'
               '仍缺地形、近景细节、室内/通行/碰撞数据，不是完整精确关卡。模型保留Pak记录号可核查。\n'
               '没有补造缺失建筑、地形、碰撞或不可见面。所有第三方资源仅供本地核验，未上传。\n')
    bpy.context.window.scene = candidate
    camera_for(candidate, world_objects)
    bpy.ops.wm.save_as_mainfile(filepath=str(destination))
    report = {'blend': str(destination), 'gallery_mesh_objects': len(gallery_objects),
              'raw_coordinate_mesh_objects': len(world_objects),
              'hidden_mode_variant_mesh_objects': sum(len(c.objects) for c in mode_variants.values()),
              'gallery_vertices': sum(len(o.data.vertices) for o in gallery_objects),
              'gallery_triangles': sum(len(o.data.polygons) for o in gallery_objects),
              'raw_vertices': sum(len(o.data.vertices) for o in world_objects),
              'raw_triangles': sum(len(o.data.polygons) for o in world_objects),
              'complete_level': False, 'invented_geometry': False}
    (ROOT / 'blender-build-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps(report, indent=2), flush=True)


if __name__ == '__main__':
    main()
