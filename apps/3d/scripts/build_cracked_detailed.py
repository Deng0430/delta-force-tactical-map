"""Assemble the recovered terrain and traceable scene meshes in a NEW project."""
import argparse
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_resource_white_models import ROOT as OLD, BY_ID, ASSOCIATIONS, build_mesh, camera_for, configure

BASE = Path(__file__).resolve().parents[1]
OUT = BASE / 'resources' / 'exports-cracked-detailed-v1'
HEIGHTFIELD = BASE / 'resources' / 'cracked-source-data' / 'terrain-heightfield.npz'


def array_mesh(name, vertices, faces, collection, material):
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(len(vertices))
    mesh.vertices.foreach_set('co', np.asarray(vertices, dtype=np.float32).ravel())
    mesh.loops.add(faces.size)
    mesh.loops.foreach_set('vertex_index', np.asarray(faces, dtype=np.int32).ravel())
    mesh.polygons.add(len(faces))
    mesh.polygons.foreach_set('loop_start', np.arange(0, faces.size, 3, dtype=np.int32))
    mesh.polygons.foreach_set('loop_total', np.full(len(faces), 3, dtype=np.int32))
    mesh.update()
    if mesh.validate():
        raise ValueError('Mesh required repair')
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)
    mesh.materials.append(material)
    return obj


def terrain(collection, material, step=2):
    data = np.load(HEIGHTFIELD, allow_pickle=False)
    height = data['height_m']
    dy, dx = np.gradient(height[::step, ::step], step)
    normals = np.stack((-dx, dy, np.ones_like(dx)), axis=-1)
    normals /= np.linalg.norm(normals, axis=-1, keepdims=True)
    objects = []
    tile_size = 252
    assert tile_size % step == 0
    for y0 in range(0, 2016, tile_size):
        for x0 in range(0, 2016, tile_size):
            x = np.arange(x0, x0 + tile_size + 1, step)
            y = np.arange(y0, y0 + tile_size + 1, step)
            xx, yy = np.meshgrid(x, y)
            vertices = np.column_stack((xx.ravel(), (2016 - yy).ravel(), height[yy, xx].ravel()))
            ids = np.arange(xx.size, dtype=np.int32).reshape(xx.shape)
            a, b, c, d = ids[:-1, :-1].ravel(), ids[:-1, 1:].ravel(), ids[1:, :-1].ravel(), ids[1:, 1:].ravel()
            faces = np.concatenate((np.column_stack((a, c, b)), np.column_stack((b, c, d))))
            obj = array_mesh(f'Terrain_{x0:04}_{y0:04}', vertices, faces, collection, material)
            obj['terrain_source'] = 'CDLOD plaintext heightfield; no invented samples'
            obj['sample_spacing_m'] = step
            obj['source_grid_origin_xy'] = (x0, y0)
            obj.data.polygons.foreach_set('use_smooth', np.ones(len(faces), dtype=bool))
            # Shared tile vertices must have the same normals, not independent
            # tile-edge averages (which would draw artificial rectangular seams).
            obj.data.normals_split_custom_set_from_vertices(normals[yy//step, xx//step].reshape(-1, 3))
            objects.append(obj)
    return objects


def detail_placements():
    records = json.loads((OUT / 'detail-surface-audit.json').read_text(encoding='utf-8'))
    chosen, excluded, seen = [], [], set()
    for r in records:
        bounds = np.array(r['world_bounds'])
        q = r['fine_to_hlod_surface_quantiles_m']
        reverse = r['hlod_to_fine_surface_quantiles_m']
        # Accept only building volumes corroborated by their placed HLOD surfaces.
        if min(bounds[1]-bounds[0]) < 1 or q[3] > .6 or q[5] > 1.6 or reverse is None or reverse[3] > .6:
            excluded.append({'mesh_id': r['mesh_id'], 'package_record': r['package_record'],
                             'component_export_index': r['component_export_index'],
                             'reason': 'Insufficient whole-building surface agreement or non-volumetric mesh'})
            continue
        key = (r['mesh_id'], tuple(np.round(np.array(r['matrix_blender']).ravel(), 4)))
        if key in seen:
            excluded.append({'mesh_id': r['mesh_id'], 'reason': 'Duplicate same asset and world transform'})
            continue
        seen.add(key)
        r['name_from_direct_pak_index'] = False
        r['association_evidence'] = 'Lexical source group candidate, semantic mesh form and independent placed HLOD surface cross-check'
        chosen.append(r)
    return chosen, excluded


def assemble_details(scene, white):
    placements, excluded = detail_placements()
    collection = bpy.data.collections.new('03_FINE_BUILDINGS_SOURCE_TRANSFORMS')
    scene.collection.children.link(collection)
    objects = []
    for r in placements:
        obj = build_mesh(BY_ID[r['mesh_id']], collection, white)
        obj.name = r['candidate_asset_path'].rsplit('/', 1)[-1].removeprefix('SM_BatchH0_').split('_'+r['candidate_asset_path'].split('_')[-1])[0] + f"__{r['package_record']}_{r['component_export_index']}"
        obj.matrix_world = Matrix(r['matrix_blender'])
        obj['candidate_asset_path'] = r['candidate_asset_path']
        obj['placement_source_package'] = r['package_record']
        obj['placement_component_index'] = r['component_export_index']
        obj['asset_name_evidence'] = r['association_evidence']
        obj['name_recovered_from_decrypted_index'] = False
        obj['original_actor_transform_unverified'] = False
        obj['transform_scope'] = 'Serialized scene component + AttachParent chain; no guessed alignment'
        objects.append(obj)
    return collection, objects, placements, excluded


def residual_hlod(scene, white, placements):
    collection = bpy.data.collections.new('02_HLOD_CONTEXT_WITH_LOCAL_OVERLAPS_HIDDEN')
    scene.collection.children.link(collection)
    originals = bpy.data.collections.new('REFERENCE_ORIGINAL_HLOD_HIDDEN')
    scene.collection.children.link(originals)
    masks = []
    for r in placements:
        info = BY_ID[r['mesh_id']]
        masks.append((np.linalg.inv(r['matrix_blender']), np.array(info['bounds_min_m'])-.6,
                      np.array(info['bounds_max_m'])+.6))
    objects, reports = [], []
    for k, a in ASSOCIATIONS.items():
        if a['group'] != '/Game/Maps/BuildMaps/Cracked':
            continue
        original = build_mesh(BY_ID[k], originals, white)
        data = np.load(OLD / BY_ID[k]['geometry'])
        vertices, faces = data['vertices'], data['faces']
        remove = np.zeros(len(faces), dtype=bool)
        if '_Rock_' not in a['candidate_asset_path']:
            for inv, low, high in masks:
                local = vertices @ inv[:3, :3].T + inv[:3, 3]
                inside = np.all((local >= low) & (local <= high), axis=1)
                # All three vertices must lie within a verified building envelope.
                # This is a reversible display mask, not source triangle ownership.
                remove |= inside[faces].all(axis=1)
        kept = faces[~remove]
        obj = array_mesh(original.name + '_context', vertices, kept, collection, white)
        for key in original.keys():
            obj[key] = original[key]
        obj['hlod_masked_triangle_count'] = int(remove.sum())
        obj['hlod_mask_method'] = 'All vertices inside oriented fine-building envelope + 0.6m; rocks untouched; original retained separately'
        objects.append(obj)
        reports.append({'id': k, 'original_triangles': len(faces), 'masked_triangles': int(remove.sum()),
                        'remaining_triangles': len(kept)})
    originals.hide_render = True
    originals.hide_viewport = True
    return collection, originals, objects, reports


def detail_camera(scene, obj):
    low, high = camera_for(scene, [obj])
    center = (low + high) / 2
    span = max(high-low)
    direction = (obj.matrix_world.to_3x3() @ Vector((.75, -.95, 1.15))).normalized()
    scene.camera.location = center + direction * span * 2
    scene.camera.rotation_euler = (center-scene.camera.location).to_track_quat('-Z', 'Y').to_euler()
    points = [scene.camera.rotation_euler.to_matrix().transposed() @ (obj.matrix_world @ Vector(c)-center)
              for c in obj.bound_box]
    width = max(p.x for p in points)-min(p.x for p in points)
    height = max(p.y for p in points)-min(p.y for p in points)
    scene.camera.data.ortho_scale = max(width, height*scene.render.resolution_x/scene.render.resolution_y)*1.35


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--rebuild', action='store_true')
    parser.add_argument('--preview-only', action='store_true')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    destination = OUT / 'cracked-terrain-and-detail.blend'
    if destination.exists() and not args.rebuild:
        raise FileExistsError('Preserve user edits; --rebuild is only for this task-generated project')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = 'CRACKED_TERRAIN_AND_DETAIL'
    configure(scene)
    ground_mat = bpy.data.materials.new('Terrain neutral clay')
    ground_mat.diffuse_color = (0.54, 0.55, 0.56, 1)
    white = bpy.data.materials.new('White scene geometry')
    white.diffuse_color = (0.84, 0.85, 0.86, 1)
    ground_collection = bpy.data.collections.new('01_REAL_TERRAIN_2M_GRID')
    scene.collection.children.link(ground_collection)
    ground = terrain(ground_collection, ground_mat)
    print(f'Terrain built: {len(ground)} tiles', flush=True)
    fine_collection, fine, placements, excluded = assemble_details(scene, white)
    hlod_collection, originals, hlods, overlap_reports = residual_hlod(scene, white, placements)
    objects = ground + hlods + fine
    bpy.context.view_layer.update()
    camera_for(scene, objects)
    scene.render.filepath = str(OUT / 'terrain-overview.png')
    bpy.ops.render.render(write_still=True)
    camera_for(scene, objects, top=True)
    scene.render.filepath = str(OUT / 'terrain-top.png')
    bpy.ops.render.render(write_still=True)
    camera_for(scene, fine)
    scene.render.filepath = str(OUT / 'city-detailed.png')
    bpy.ops.render.render(write_still=True)
    fine_collection.hide_render = True
    hlod_collection.hide_render = True
    originals.hide_render = False
    scene.render.filepath = str(OUT / 'city-before.png')
    bpy.ops.render.render(write_still=True)
    fine_collection.hide_render = False
    hlod_collection.hide_render = False
    originals.hide_render = True
    for record, name in ((1098, 'office'), (1125, 'apartment'), (1163, 'hotel')):
        selected = [o for o in fine if o['source_record'].startswith(f'record-{record:05}-')]
        detail_camera(scene, selected[0])
        scene.render.filepath = str(OUT / f'detail-{name}.png')
        bpy.ops.render.render(write_still=True)
    if args.preview_only:
        return
    camera_for(scene, fine)
    for o in scene.objects:
        o.select_set(False)
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT / 'cracked-terrain-and-detail.glb'), export_format='GLB',
                              use_selection=True, use_active_scene=True, export_apply=False,
                              export_cameras=False, export_lights=False, export_yup=True)
    for o in objects:
        o.select_set(False)
    notes = bpy.data.texts.new('START_HERE_地形与精细建筑')
    notes.write('地形来自未加密CDLOD高度数据，保留1m源高度网格；当前工程使用2m采样三角网格。\n'
                '精细建筑按明文组件与父级记录放置。网格名称为排序+外形+HLOD表面对照推定，不是解密索引直接给出的名字。\n'
                '旧HLOD重叠面通过建筑包围范围做可逆显示筛除，原始完整HLOD在REFERENCE分组保留且默认隐藏。\n'
                '部分近景、室内与小物件仍缺失；不是完整精确关卡，未验证碰撞和通行。\n'
                '所有源文件和旧版白模保持不变，资源只用于本地核验，未上传。\n')
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                area.spaces.active.clip_end = 10000
                area.spaces.active.overlay.show_floor = False
                area.spaces.active.overlay.show_axis_x = False
                area.spaces.active.overlay.show_axis_y = False
                area.spaces.active.shading.color_type = 'MATERIAL'
                area.spaces.active.shading.show_cavity = True
    bpy.ops.wm.save_as_mainfile(filepath=str(destination))
    report = {'terrain_tiles': len(ground), 'terrain_triangles': sum(len(o.data.polygons) for o in ground),
              'hlod_objects': len(hlods), 'fine_building_instances': len(fine),
              'fine_unique_mesh_buffers': len({p['mesh_id'] for p in placements}),
              'fine_triangles': sum(len(o.data.polygons) for o in fine),
              'mesh_objects': len(objects), 'placements': placements, 'excluded': excluded,
              'overlap_masks': overlap_reports, 'original_hlod_kept_hidden': True,
              'overlap_mask_is_approximate': True,
              'triangles': sum(len(o.data.polygons) for o in objects), 'complete_level': False}
    (OUT / 'detailed-build-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps({k:v for k,v in report.items() if k not in ('placements','excluded','overlap_masks')}, indent=2), flush=True)


if __name__ == '__main__':
    main()
