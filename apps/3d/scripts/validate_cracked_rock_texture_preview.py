"""Check an inferred preview's preservation/export; not material authenticity.

Validation here proves the selected candidate PNGs are embedded intact and that
geometry/placement were preserved. It does NOT prove original shader bindings.
"""
import hashlib
import io
import json
from pathlib import Path
import sys

import numpy as np

BASE = Path(__file__).resolve().parents[1]
OUT = BASE / 'resources/exports-cracked-source-materials'


def images_check():
    from PIL import Image
    from validate_cracked_rocks import glb_images
    report = json.loads((OUT / 'rock-texture-preview-build-report.json').read_text())
    original = glb_images(OUT / 'cracked-source-fine-rocks.glb')
    actual = glb_images(OUT / 'cracked-rock-texture-preview.glb')
    assert len(original) == 221 and len(actual) == 229
    maximum = 0
    for name, raw in original.items():
        a = np.array(Image.open(io.BytesIO(actual[name])).convert('RGB'))
        b = np.array(Image.open(io.BytesIO(raw)).convert('RGB'))
        assert np.array_equal(a, b), name
    expected = {}
    for binding in report['bindings']:
        from project_paths import legacy_path
        path = legacy_path(binding['image'])
        assert hashlib.sha256(path.read_bytes()).hexdigest() == binding['png_sha256']
        expected[path.stem] = path
        expected[f"ROCK_PREVIEW_SOURCE_{binding['source_texture_record']:05}"] = path
    added = set(actual) - set(original)
    assert len(added) == 8
    for name in added:
        a = np.array(Image.open(io.BytesIO(actual[name])).convert('RGB'))
        b = np.array(Image.open(expected[name]).convert('RGB'))
        assert a.shape == b.shape
        error = int(np.max(np.abs(a.astype(np.int16) - b.astype(np.int16))))
        assert error == 0, (name, error)
        maximum = max(maximum, error)
    result = dict(embedded_images=229, unchanged_building_and_ground_images=221,
                  rock_candidate_images_checked=8, max_candidate_rgb_difference=maximum,
                  no_external_image_dependencies=True, original_material_binding_proven=False,
                  scope='Preservation and selected-image identity only; matching remains inferred')
    (OUT / 'rock-texture-preview-image-validation.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result, indent=2))


def scene_check():
    import bpy
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from project_paths import legacy_path
    from build_cracked_ground_materials import mesh_digest, building_material_digest
    from build_cracked_rock_texture_preview import uv_digest
    from replace_cracked_rocks import visible_meshes
    from validate_cracked_detailed import used_world_bounds
    report = json.loads((OUT / 'rock-texture-preview-build-report.json').read_text())
    assert report['preview_only'] and not report['original_material_index_restored']
    bindings = {r['mesh_id']: r for r in report['bindings']}
    objects = visible_meshes()
    assert len(objects) == 3810 and sum(len(o.data.polygons) for o in objects) == 3565780
    rocks = []
    unique = set()
    for obj in objects:
        saved = report['source_objects'][obj.name]
        assert obj.data.name == saved['mesh_name']
        assert mesh_digest(obj.data) == saved['geometry_sha256']
        assert uv_digest(obj.data) == saved['uv_sha256']
        assert np.array_equal(np.array(obj.matrix_world), saved['matrix'])
        if not obj.get('rock_placement_id'):
            assert building_material_digest(obj.data) == saved['material_uv_sha256']
            continue
        rocks.append(obj)
        binding = bindings[obj['source_mesh_id']]
        assert obj['rock_texture_scope'] == 'INFERRED_MATCH_PREVIEW_ONLY'
        assert not obj['rock_material_restored']
        material = obj.data.materials[0]
        assert not material['original_material_binding_verified']
        assert material['source_texture_record'] == binding['source_texture_record']
        image = material.node_tree.nodes.active.image
        assert image.packed_file is not None
        assert hashlib.sha256(bytes(image.packed_file.data)).hexdigest() == binding['png_sha256']
        unique.add(obj['source_mesh_id'])
    assert len(rocks) == 503 and len(unique) == 8
    old = bpy.data.collections['02_ROCKS_HLOD_CONTEXT']
    assert old.hide_render and old.hide_viewport
    for path, digest in report['protected_projects_sha256'].items():
        assert hashlib.sha256(legacy_path(path).read_bytes()).hexdigest() == digest
    expected = {o.name: used_world_bounds(o) for o in objects}
    bpy.context.scene.render.filepath = str(OUT / 'reopened-rock-texture-preview.png')
    bpy.ops.render.render(write_still=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(OUT / 'cracked-rock-texture-preview.glb'))
    bpy.context.view_layer.update()
    imported = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    assert len(imported) == len(expected)
    maximum = 0
    for obj in imported:
        error = float(np.max(np.abs(used_world_bounds(obj) - expected[obj.name])))
        assert error < .002, (obj.name, error)
        maximum = max(maximum, error)
    result = dict(blend_reopened=True, visible_mesh_objects=3810, triangles=3565780,
                  rock_instances_with_candidate_textures=503, unique_rock_meshes=8,
                  all_geometry_uvs_and_transforms_unchanged=True,
                  building_and_ground_materials_unchanged=True, protected_projects_unchanged=True,
                  all_eight_candidate_images_packed=True, coarse_rocks_remain_hidden=True,
                  glb_reimported=True, max_glb_bounds_difference_m=maximum,
                  original_material_binding_proven=False)
    (OUT / 'rock-texture-preview-scene-validation.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps(result, indent=2), flush=True)


if __name__ == '__main__':
    try:
        import bpy
    except ImportError:
        images_check()
    else:
        scene_check()
