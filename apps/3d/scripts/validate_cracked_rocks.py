"""Validate reopened source-rock replacement and unchanged textures/geometry.

Ordinary Python checks embedded GLB images. Background Blender checks original
source matrices by an independent quaternion route, meshes/UVs and round trip.
"""
import hashlib
import io
import json
from pathlib import Path
import struct
import sys

import numpy as np

BASE = Path(__file__).resolve().parents[1]
OUT = BASE / 'resources/exports-cracked-source-materials'
ROCKS = OUT / 'rocks'
WHITE = BASE / 'resources/exports-cracked-detailed-v2'
RAW = BASE / 'resources/backup-20261109111225/plain-chunk82'


def glb_images(path):
    raw = path.read_bytes()
    assert struct.unpack_from('<4sII', raw) == (b'glTF', 2, len(raw))
    length, kind = struct.unpack_from('<I4s', raw, 12)
    assert kind == b'JSON'
    info = json.loads(raw[20:20 + length])
    size, kind = struct.unpack_from('<I4s', raw, 20 + length)
    assert kind == b'BIN\x00'
    binary = raw[28 + length:28 + length + size]
    images = {}
    for image in info['images']:
        assert 'uri' not in image and 'bufferView' in image
        view = info['bufferViews'][image['bufferView']]
        start = view.get('byteOffset', 0)
        images[image['name']] = binary[start:start + view['byteLength']]
    return images


def image_check():
    from PIL import Image
    before = glb_images(OUT / 'cracked-source-ground-materials.glb')
    after = glb_images(OUT / 'cracked-source-fine-rocks.glb')
    assert set(before) == set(after) and len(after) == 221
    maximum = 0
    for name, contents in after.items():
        a = np.array(Image.open(io.BytesIO(contents)).convert('RGB'))
        b = np.array(Image.open(io.BytesIO(before[name])).convert('RGB'))
        assert a.shape == b.shape
        delta = int(np.max(np.abs(a.astype(np.int16) - b.astype(np.int16))))
        assert delta == 0, (name, delta)
        maximum = max(maximum, delta)
    result = dict(embedded_images_checked=len(after), max_rgb_change_from_ground_scene=maximum,
                  no_external_image_dependencies=True, rock_images_added=False)
    (OUT / 'rock-replacement-image-validation.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result, indent=2))


def scene_check():
    import bpy
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from project_paths import legacy_path
    from validate_cracked_detailed import alternate_ue_matrix, read_vertices, read_faces, used_world_bounds
    from build_cracked_ground_materials import mesh_digest, building_material_digest
    from replace_cracked_rocks import visible_meshes
    manifest = json.loads((ROCKS / 'rock-assembly-manifest.json').read_text())
    build = json.loads((OUT / 'rock-replacement-build-report.json').read_text())
    ground_report = json.loads((OUT / 'ground-scene-build-report.json').read_text())
    packages = {p['record']: p for p in json.loads((RAW / 'package-metadata.json').read_text())['packages']}
    entries = {r['id']: r for r in manifest['instances']}
    definitions = {r['mesh_id']: r for r in manifest['definitions'].values()}
    matrices = {}
    data_cache = {}
    arrays = {(r['package'], r['component']): r for r in manifest['native_array_checks']}
    assert len(arrays) == 103
    for key, check in arrays.items():
        package = packages[key[0]]
        export = package['exports'][key[1] - 1]
        if key[0] not in data_cache:
            data_cache[key[0]] = (RAW / package['export_source']).read_bytes()
        data = data_cache[key[0]]
        offset, count = check['native_matrix_array_offset'], check['instance_count']
        end = export['serial_offset'] - package['header_size'] + export['serial_size']
        assert export['native_offset'] <= offset and offset + 8 + count * 64 <= end <= len(data)
        assert struct.unpack_from('<2i', data, offset) == (64, count)
        props = {p['name']: p for p in export['properties']}
        if 'PerInstanceBuildDataIds' in props:
            guid_count = struct.unpack_from('<i', data, props['PerInstanceBuildDataIds']['data_offset'])[0]
            assert guid_count == count == check['per_instance_guid_count']
        raw = np.frombuffer(data, '<f4', count=count * 16, offset=offset + 8).reshape(count, 4, 4)
        assert np.isfinite(raw).all() and np.allclose(raw[:, :, 3], [0, 0, 0, 1], atol=1e-6, rtol=0)
        matrices[key] = raw.transpose(0, 2, 1)
    seen_instances = {key: set() for key in arrays}
    near = [o for o in bpy.context.scene.objects if o.get('rock_placement_id')]
    assert len(near) == 503 and {o['rock_placement_id'] for o in near} == set(entries)
    checked = set()
    maximum_matrix_error = 0
    conversion = np.diag([.01, -.01, .01, 1])
    ci = np.linalg.inv(conversion)
    for obj in near:
        item = entries[obj['rock_placement_id']]
        definition = definitions[item['mesh_id']]
        info = definition['mesh']
        if item['mesh_id'] not in checked:
            data = np.load(WHITE / info['geometry'])
            assert np.array_equal(read_vertices(obj), data['vertices'])
            assert np.array_equal(read_faces(obj), data['faces'])
            assert hashlib.sha256((RAW / info['source']).read_bytes()).hexdigest() == definition['source_sha256']
            uv = np.load(ROCKS / definition['uv_file'])['uv0'].copy()
            assert hashlib.sha256(uv.tobytes()).hexdigest() == definition['source_uv_sha256']
            uv[:, 1] = 1 - uv[:, 1]
            indices = np.empty(len(obj.data.loops), np.int32)
            obj.data.loops.foreach_get('vertex_index', indices)
            actual = np.empty((len(indices), 2), np.float32)
            obj.data.uv_layers['SOURCE_UV0'].uv.foreach_get('vector', actual.ravel())
            assert np.array_equal(actual, uv[indices])
            checked.add(item['mesh_id'])
        expected = alternate_ue_matrix(packages[item['package_record']], item['component_export_index'])
        if item['is_native_instance']:
            key = (item['package_record'], item['component_export_index'])
            index = item['instance_index']
            assert 0 <= index < arrays[key]['instance_count'] and index not in seen_instances[key]
            seen_instances[key].add(index)
            expected = expected @ matrices[key][index]
        expected = conversion @ expected @ ci
        error = float(np.max(np.abs(np.array(obj.matrix_world) - expected)))
        assert error < .001, (item['id'], error)
        maximum_matrix_error = max(maximum_matrix_error, error)
        assert not obj.modifiers and obj.get('rock_material_restored') is False
    assert len(checked) == 8
    assert all(len(seen_instances[key]) == check['instance_count'] for key, check in arrays.items())
    for name, saved in build['preserved_objects'].items():
        obj = bpy.data.objects[name]
        assert obj.data.name == saved['mesh_name']
        assert mesh_digest(obj.data) == saved['mesh_sha256']
        assert building_material_digest(obj.data) == saved['material_uv_sha256']
        assert np.array_equal(np.array(obj.matrix_world), saved['matrix'])
    old = bpy.data.collections['02_ROCKS_HLOD_CONTEXT']
    assert old.hide_render and old.hide_viewport and len(old.objects) == 40
    for obj in old.objects:
        assert mesh_digest(obj.data) == ground_report['unique_mesh_geometry_sha256'][obj.data.name]
    for path, digest in build['source_projects_sha256'].items():
        assert hashlib.sha256(legacy_path(path).read_bytes()).hexdigest() == digest
    visible = visible_meshes()
    assert len(visible) == 3810
    assert not any(o in visible for o in old.objects) and all(o in visible for o in near)
    triangles = sum(len(o.data.polygons) for o in visible)
    assert triangles == build['triangles']
    expected_bounds = {o.name: used_world_bounds(o) for o in visible}
    bpy.context.scene.render.filepath = str(OUT / 'reopened-fine-rocks.png')
    bpy.ops.render.render(write_still=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(OUT / 'cracked-source-fine-rocks.glb'))
    bpy.context.view_layer.update()
    imported = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    assert len(imported) == len(expected_bounds)
    bounds_error = 0
    for obj in imported:
        error = float(np.max(np.abs(used_world_bounds(obj) - expected_bounds[obj.name])))
        assert error < .002, (obj.name, error)
        bounds_error = max(bounds_error, error)
    result = dict(blend_reopened=True, source_exact_rock_meshes=len(checked), original_rock_placements_checked=len(near),
                  native_arrays_independently_checked=len(arrays), original_uv0_checked=True,
                  max_source_matrix_difference=maximum_matrix_error, preserved_building_and_ground_objects=len(build['preserved_objects']),
                  buildings_ground_materials_uvs_and_transforms_unchanged=True,
                  coarse_rock_groups_preserved_hidden=40, source_projects_unchanged=True,
                  visible_mesh_objects=len(visible), triangles=triangles, glb_reimported=True,
                  max_glb_world_bounds_difference_m=bounds_error, rock_materials_restored=False,
                  near_instances_without_close_coarse_surface_confirmation=len(build['near_instances_not_confirmed_by_coarse_surface']))
    (OUT / 'rock-replacement-scene-validation.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result, indent=2), flush=True)


if __name__ == '__main__':
    try:
        import bpy
    except ImportError:
        image_check()
    else:
        scene_check()
