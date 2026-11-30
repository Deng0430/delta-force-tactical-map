"""Replace coarse rock display with source near-rock geometry in a NEW scene.

Open cracked-source-ground-materials.blend in background Blender first. Coarse
rocks remain hidden as a reversible reference; buildings and ground are intact.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from project_paths import legacy_path
from build_cracked_detailed import array_mesh
from build_cracked_ground_materials import mesh_digest, building_material_digest
from build_resource_white_models import camera_for
from validate_cracked_detailed import read_vertices, read_faces, used_world_bounds

OUT = BASE / 'resources/exports-cracked-source-materials'
ROCKS = OUT / 'rocks'
WHITE = BASE / 'resources/exports-cracked-detailed-v2'
SOURCE = OUT / 'cracked-source-ground-materials.blend'


def visible_meshes():
    def visible_collection(collection):
        if collection.hide_render or collection.hide_viewport:
            return False
        if collection == bpy.context.scene.collection:
            return True
        return True
    return [o for o in bpy.context.scene.objects if o.type == 'MESH'
            and not o.hide_render and any(visible_collection(c) for c in o.users_collection)]


def make_bvh(objects):
    vertices, faces, offset = [], [], 0
    for obj in objects:
        v = read_vertices(obj)
        m = np.array(obj.matrix_world)
        v = v @ m[:3, :3].T + m[:3, 3]
        f = read_faces(obj)
        vertices.append(v)
        faces.append(f + offset)
        offset += len(v)
    return BVHTree.FromPolygons(np.concatenate(vertices).tolist(), np.concatenate(faces).tolist(), all_triangles=True)


def surface_audit(old, near):
    tree = make_bvh(old)
    rows = []
    for obj in near:
        vertices, faces = read_vertices(obj), read_faces(obj)
        # Deterministic distributed vertices plus face centres, not bounding boxes.
        vertices = vertices[::max(1, len(vertices) // 72)]
        source_vertices = read_vertices(obj)
        centres = source_vertices[faces[::max(1, len(faces) // 40)]].mean(axis=1)
        points = np.concatenate((vertices, centres))
        m = np.array(obj.matrix_world)
        points = points @ m[:3, :3].T + m[:3, 3]
        distances = np.array([tree.find_nearest(Vector(p))[3] for p in points])
        rows.append(dict(id=obj['rock_placement_id'], mesh_id=obj['source_mesh_id'], samples=len(points),
                         quantiles_m=np.quantile(distances, [0, .1, .5, .9, 1]).tolist(),
                         fraction_within_1m=float(np.mean(distances <= 1))))
    fine_tree = make_bvh(near)
    reverse = []
    for obj in old:
        vertices, faces = read_vertices(obj), read_faces(obj)
        points = vertices[faces[::max(1, len(faces) // 400)]].mean(axis=1)
        m = np.array(obj.matrix_world)
        points = points @ m[:3, :3].T + m[:3, 3]
        distances = np.array([fine_tree.find_nearest(Vector(p))[3] for p in points])
        reverse.append(dict(name=obj.name, samples=len(points),
                            quantiles_m=np.quantile(distances, [0, .1, .5, .9, 1]).tolist(),
                            fraction_within_1m=float(np.mean(distances <= 1))))
    by_mesh = {}
    for row in rows:
        by_mesh.setdefault(row['mesh_id'], []).append(row)
    type_checks = {key: dict(instances=len(group),
                            instances_median_within_2m=sum(r['quantiles_m'][2] <= 2 for r in group),
                            median_of_instance_medians_m=float(np.median([r['quantiles_m'][2] for r in group])))
                   for key, group in by_mesh.items()}
    result = dict(near_instances=rows, coarse_groups=reverse, per_mesh=type_checks,
                  near_median_over_2m=[r['id'] for r in rows if r['quantiles_m'][2] > 2],
                  coarse_median_over_2m=[r['name'] for r in reverse if r['quantiles_m'][2] > 2],
                  note='HLOD is incomplete for small rocks; forward mismatches remain reported, not repositioned or described as verified surface matches. Original source placement is retained.')
    (ROCKS / 'rock-surface-audit.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--rebuild', action='store_true')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    destination = OUT / 'cracked-source-fine-rocks.blend'
    if destination.exists() and not args.rebuild:
        raise FileExistsError('Preserve manual edits; fine-rock scene already exists')
    assert Path(bpy.data.filepath) == SOURCE
    protected = [SOURCE, OUT / 'cracked-source-ground-materials.glb',
                 OUT / 'cracked-source-body-materials.blend', OUT / 'cracked-source-body-materials.glb',
                 WHITE / 'cracked-complete-buildings-v2.blend', WHITE / 'cracked-complete-buildings-v2.glb']
    hashes = {str(p.relative_to(BASE)): hashlib.sha256(p.read_bytes()).hexdigest() for p in protected}
    manifest = json.loads((ROCKS / 'rock-assembly-manifest.json').read_text())
    definitions = manifest['definitions']
    scene = bpy.context.scene
    old_collection = bpy.data.collections['02_ROCKS_HLOD_CONTEXT']
    old = list(old_collection.objects)
    original_visible = visible_meshes()
    assert len(old) == 40 and len(original_visible) == 3347
    preserved = [o for o in original_visible if o not in old]
    snapshot = {o.name: dict(mesh_name=o.data.name, mesh_sha256=mesh_digest(o.data),
                             material_uv_sha256=building_material_digest(o.data),
                             matrix=np.array(o.matrix_world).tolist()) for o in preserved}
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.color_type = 'TEXTURE'
    scene.render.filepath = str(OUT / 'city-rocks-before.png')
    bpy.ops.render.render(write_still=True)
    collection = bpy.data.collections.new('02_ROCKS_NEAR_SOURCE_503')
    scene.collection.children.link(collection)
    material = old[0].data.materials[0]
    cache = {}
    near = []
    for item in manifest['instances']:
        definition = definitions[item['asset']]
        info = definition['mesh']
        name = item['asset'].rsplit('/', 1)[-1].removeprefix('SM_BatchH0_').rsplit('_', 1)[0]
        name = name[:44] + '__' + item['id']
        if item['mesh_id'] in cache:
            obj = bpy.data.objects.new(name, cache[item['mesh_id']])
            collection.objects.link(obj)
        else:
            geometry = np.load(WHITE / info['geometry'])
            obj = array_mesh(name, geometry['vertices'], geometry['faces'], collection, material)
            uv = np.load(ROCKS / definition['uv_file'])['uv0'].copy()
            uv[:, 1] = 1 - uv[:, 1]
            indices = np.empty(len(obj.data.loops), np.int32)
            obj.data.loops.foreach_get('vertex_index', indices)
            layer = obj.data.uv_layers.new(name='SOURCE_UV0')
            layer.uv.foreach_set('vector', uv[indices].ravel())
            obj.data.polygons.foreach_set('use_smooth', np.ones(len(obj.data.polygons), dtype=bool))
            cache[item['mesh_id']] = obj.data
        obj.matrix_world = Matrix(item['matrix_blender'])
        obj['rock_placement_id'] = item['id']
        obj['source_mesh_id'] = item['mesh_id']
        obj['source_record'] = info['source']
        obj['source_geometry_sha256'] = info['geometry_sha256']
        obj['candidate_asset_path'] = item['asset']
        obj['source_package_record'] = item['package_record']
        obj['source_component_index'] = item['component_export_index']
        obj['source_instance_index'] = item['instance_index']
        obj['native_instance_matrix'] = item['is_native_instance']
        obj['name_from_decrypted_directory'] = False
        obj['rock_material_restored'] = False
        obj['normals_scope'] = 'Calculated smooth normals from source topology; game packed normals not decoded'
        near.append(obj)
    bpy.context.view_layer.update()
    print('ROCKS CREATED', len(near), 'unique meshes', len(cache), flush=True)
    audit = surface_audit(old, near)
    print('SURFACE AUDIT median>2m', len(audit['near_median_over_2m']), len(audit['coarse_median_over_2m']), flush=True)
    # All old coarse groups must be covered. The small Rock_30 source has 17
    # placements not represented closely by the old rock-only HLOD; retain its
    # original component/native coordinates rather than snapping to a proxy.
    # Other seven source types agree at every instance median, and Rock_30 has
    # 15 additional anchors within 2 m. Do not silently generalize this exception.
    unresolved = {obj['source_mesh_id'] for obj in near if obj['rock_placement_id'] in audit['near_median_over_2m']}
    if audit['coarse_median_over_2m'] or unresolved - {'record-01290-041694735'}:
        raise ValueError('Rock coverage or a new asset mismatch needs review')
    if audit['per_mesh']['record-01290-041694735']['instances_median_within_2m'] < 15:
        raise ValueError('Small-rock association lacks its existing surface anchors')
    old_collection.hide_render = True
    old_collection.hide_viewport = True
    old_collection['replacement'] = 'Near source rocks active in 02_ROCKS_NEAR_SOURCE_503; old geometry retained as hidden reference'
    scene.name = 'CRACKED_GROUND_BUILDINGS_AND_NEAR_ROCKS'
    scene.render.filepath = str(OUT / 'city-rocks-after.png')
    bpy.ops.render.render(write_still=True)
    # Closer comparison of a city-edge group and a large cliff.
    buildings = [o for o in preserved if o.get('category') in ('named_building', 'merged_building')]
    building_centre = np.mean([(used_world_bounds(o).mean(axis=0)) for o in buildings], axis=0)
    large = sorted(near, key=lambda o: np.linalg.norm(used_world_bounds(o)[1] - used_world_bounds(o)[0]), reverse=True)
    candidate = min(large[:150], key=lambda o: np.linalg.norm(used_world_bounds(o).mean(axis=0) - building_centre))
    centre = used_world_bounds(candidate).mean(axis=0)
    cluster = [o for o in near if np.linalg.norm(used_world_bounds(o).mean(axis=0)[:2] - centre[:2]) < 55]
    collection.hide_render = True
    old_collection.hide_render = False
    camera_for(scene, cluster)
    scene.render.filepath = str(OUT / 'rock-cluster-before.png')
    bpy.ops.render.render(write_still=True)
    collection.hide_render = False
    old_collection.hide_render = True
    scene.render.filepath = str(OUT / 'rock-cluster-after.png')
    bpy.ops.render.render(write_still=True)
    camera_for(scene, buildings)
    visible = visible_meshes()
    assert len(visible) == 3810 and len(near) == 503 and len(cache) == 8
    for obj in preserved:
        saved = snapshot[obj.name]
        assert mesh_digest(obj.data) == saved['mesh_sha256']
        assert building_material_digest(obj.data) == saved['material_uv_sha256']
        assert np.array_equal(np.array(obj.matrix_world), saved['matrix'])
    for obj in scene.objects:
        obj.select_set(obj in visible)
    bpy.context.view_layer.objects.active = buildings[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT / 'cracked-source-fine-rocks.glb'), export_format='GLB',
                             use_selection=True, use_active_scene=True, export_apply=False,
                             export_cameras=False, export_lights=False, export_yup=True)
    for obj in scene.objects:
        obj.select_set(False)
    text = bpy.data.texts.new('START_HERE_精细岩石替换')
    text.write('已按明文组件与原生实例矩阵放置8种岩石/崖壁网格，共503个实例。\n'
               '40个旧远景合并岩石隐藏保留，不与新岩石重叠；可在集合中切换比较，勿同时开启。\n'
               '地面和建筑的几何、变换、材质及UV未改变。原工程和批准白模未覆盖。\n'
               '岩石UV0已保留，目前仍为白色检查材质，未恢复岩石贴图；平滑法线由几何重算，不冒充已解码原版法线。\n'
               '旧40组岩石均有近景表面对照；17个小岩石在旧HLOD中未获近距离表面确认，保留源坐标，未吸附旧代理。\n'
               '资源名关联不是来自解密目录，不代表已恢复全部游戏资产。\n')
    scene['near_rock_instances'] = len(near)
    scene['rock_textures_restored'] = False
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(destination))
    for path, digest in hashes.items():
        assert hashlib.sha256(legacy_path(path).read_bytes()).hexdigest() == digest
    result = dict(near_rock_instances=503, unique_rock_meshes=8, old_rock_groups_hidden=40,
                  visible_mesh_objects=len(visible), triangles=sum(len(o.data.polygons) for o in visible),
                  source_manifest='rocks/rock-assembly-manifest.json', source_projects_sha256=hashes,
                  preserved_objects=snapshot, buildings_and_ground_unchanged=True,
                  source_uv0_preserved=True, rock_textures_restored=False,
                  all_coarse_group_coverage_crosschecks_passed=True,
                  near_instances_not_confirmed_by_coarse_surface=audit['near_median_over_2m'],
                  scene_complete_game_level=False)
    (OUT / 'rock-replacement-build-report.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print('ROCK REPLACEMENT COMPLETE', len(visible), 'objects', result['triangles'], 'triangles', flush=True)


if __name__ == '__main__':
    main()
