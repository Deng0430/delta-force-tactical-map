"""Independent saved-scene/GLB checks for terrain base-colour recovery.

Run in normal Python for embedded image checks and in background Blender with
the new saved project open for geometry, building preservation and UV checks.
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
GROUND = OUT / 'ground'


def check_images():
    from PIL import Image
    bake = json.loads((GROUND / 'ground-bake-report.json').read_text())
    lookup = json.loads((OUT / 'source-material-lookup.json').read_text())
    expected = {}
    for group in lookup['groups']:
        for image in group['textures']:
            if image['slot'] == 0:
                path = OUT / image['path']
                expected[f"SOURCE_BASECOLOR_{group['group']}_{image['material_id']:03}"] = path
                expected[path.stem] = path
    for tile in bake['tiles']:
        path = GROUND / tile['png']
        assert hashlib.sha256(path.read_bytes()).hexdigest() == tile['png_sha256']
        expected[f"SOURCE_GROUND_BASECOLOR_{tile['x']:04}_{tile['y']:04}"] = path
        expected[path.stem] = path
    raw = (OUT / 'cracked-source-ground-materials.glb').read_bytes()
    assert struct.unpack_from('<4sII', raw) == (b'glTF', 2, len(raw))
    size, kind = struct.unpack_from('<I4s', raw, 12)
    assert kind == b'JSON'
    gltf = json.loads(raw[20:20 + size])
    bin_size, bin_kind = struct.unpack_from('<I4s', raw, 20 + size)
    assert bin_kind == b'BIN\x00'
    binary = raw[28 + size:28 + size + bin_size]
    maximum = 0
    ground_images = 0
    for image in gltf['images']:
        assert 'uri' not in image and 'bufferView' in image
        view = gltf['bufferViews'][image['bufferView']]
        start = view.get('byteOffset', 0)
        actual = np.array(Image.open(io.BytesIO(binary[start:start + view['byteLength']])).convert('RGB'))
        original = np.array(Image.open(expected[image['name']]).convert('RGB'))
        assert actual.shape == original.shape
        delta = int(np.max(np.abs(actual.astype(np.int16) - original.astype(np.int16))))
        assert delta == 0
        maximum = max(maximum, delta)
        ground_images += expected[image['name']].parent == GROUND
    assert ground_images == 64 and len(gltf['images']) == 221
    for material in gltf['materials']:
        if material['name'].startswith(('SOURCE_GENEBATCH_', 'SOURCE_GROUND_TILE_')):
            assert 'baseColorTexture' in material['pbrMetallicRoughness']
    result = dict(ground_embedded_images_checked=ground_images,
                  all_embedded_images_checked=len(gltf['images']), max_rgb_difference=maximum,
                  no_external_image_dependencies=True, ground_and_building_materials_have_textures=True)
    (OUT / 'ground-glb-image-validation.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result, indent=2))


def check_scene():
    import bpy
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from project_paths import legacy_path
    from build_cracked_ground_materials import visible_meshes, mesh_digest, building_material_digest
    from validate_cracked_detailed import used_world_bounds
    report = json.loads((OUT / 'ground-scene-build-report.json').read_text())
    bake = json.loads((GROUND / 'ground-bake-report.json').read_text())
    tiles = {(t['x'], t['y']): t for t in bake['tiles']}
    objects = visible_meshes()
    assert len(objects) == 3347 and sum(len(o.data.polygons) for o in objects) == 2930492
    seen = set()
    ground = 0
    for obj in objects:
        original = report['source_objects'][obj.name]
        assert np.array_equal(np.array(obj.matrix_world), original['matrix'])
        assert obj.data.name == original['mesh_name']
        if obj.data.name not in seen:
            assert mesh_digest(obj.data) == report['unique_mesh_geometry_sha256'][obj.data.name]
            if obj.get('placement_id'):
                assert building_material_digest(obj.data) == report['source_building_material_uv_sha256'][obj.data.name]
            seen.add(obj.data.name)
        if not obj.get('terrain_source'):
            continue
        ground += 1
        x, y = map(int, obj['source_grid_origin_xy'])
        tile = tiles[x, y]
        assert obj.get('source_ground_basecolour_applied')
        vertices = np.empty((len(obj.data.vertices), 3), np.float32)
        obj.data.vertices.foreach_get('co', vertices.ravel())
        u = ((vertices[:, 0] - x) * (1024 / 252) + 2) / 1028
        v = 1 - (((2016 - vertices[:, 1]) - y) * (1024 / 252) + 2) / 1028
        indices = np.empty(len(obj.data.loops), np.int32)
        obj.data.loops.foreach_get('vertex_index', indices)
        actual = np.empty((len(indices), 2), np.float32)
        obj.data.uv_layers['SOURCE_GROUND_BAKE'].uv.foreach_get('vector', actual.ravel())
        assert np.allclose(actual, np.column_stack((u, v))[indices], atol=1e-7)
        image = obj.data.materials[0].node_tree.nodes.active.image
        assert hashlib.sha256(bytes(image.packed_file.data)).hexdigest() == tile['png_sha256']
    assert ground == 64
    for path, digest in report['protected_source_sha256'].items():
        assert hashlib.sha256(legacy_path(path).read_bytes()).hexdigest() == digest
    expected = {o.name: used_world_bounds(o) for o in objects}
    bpy.context.scene.render.filepath = str(OUT / 'reopened-ground-materials.png')
    bpy.ops.render.render(write_still=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(OUT / 'cracked-source-ground-materials.glb'))
    bpy.context.view_layer.update()
    imported = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    assert len(imported) == len(expected)
    maximum = 0
    for obj in imported:
        error = float(np.max(np.abs(used_world_bounds(obj) - expected[obj.name])))
        assert error < .002, (obj.name, error)
        maximum = max(maximum, error)
    result = dict(saved_blend_reopened=True, ground_tiles_checked=ground,
                  all_geometry_and_transforms_unchanged=True, buildings_materials_and_uvs_unchanged=True,
                  protected_white_and_building_projects_unchanged=True,
                  ground_uv_and_packed_images_checked=True, visible_mesh_objects=3347, triangles=2930492,
                  glb_reimported=True, max_glb_world_bounds_difference_m=maximum,
                  source_shader_conventions_independently_game_render_verified=False)
    (OUT / 'ground-scene-validation.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result, indent=2), flush=True)


if __name__ == '__main__':
    try:
        import bpy
    except ImportError:
        check_images()
    else:
        check_scene()
