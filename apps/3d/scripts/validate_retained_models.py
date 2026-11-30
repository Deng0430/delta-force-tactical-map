"""Read-only reopen/export checks for the four current inferred previews.

Run in Blender with -- --model ember|derail|fault|colosseum. Does not render screenshots,
save a .blend, or require any retired model version. Material matching is
still inferred; these checks establish portability and file preservation.
"""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import sys

sys.dont_write_bytecode = True

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from project_paths import PROJECT_ROOT, RESOURCES
from validate_cracked_detailed import used_world_bounds

MODELS = {
    'ember': {
        'stem': 'exports-cracked-source-materials/cracked-rock-texture-preview',
        'objects': 3810, 'triangles': 3565780, 'images': 229,
    },
    'derail': {
        'stem': 'maps/derail/exports-detailed/derail-detailed-inferred-preview',
        'objects': 4759, 'triangles': 3337055, 'images': 712,
    },
    'fault': {'stem': 'maps/fault/exports-detailed/fault-detailed-inferred-preview'},
    'colosseum': {'stem': 'maps/colosseum/exports-detailed/colosseum-detailed-inferred-preview'},
}


def sha256(path):
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def check(condition, label):
    if not condition:
        raise AssertionError(label)


def validate(key):
    spec = dict(MODELS[key])
    if key in ('fault','colosseum'):
        build=json.loads((RESOURCES/'maps'/key/'exports-detailed/inferred-preview-build-report.json').read_text(encoding='utf-8'))
        spec.update(objects=build['visible_mesh_objects'],triangles=build['triangles'],images=None,
                    source_placements=build['source_placements'])
    stem = RESOURCES / spec['stem']
    blend, glb = stem.with_suffix('.blend'), stem.with_suffix('.glb')
    protected = {str(p.relative_to(PROJECT_ROOT)): sha256(p) for p in (blend, glb)}
    bpy.ops.wm.open_mainfile(filepath=str(blend))
    bpy.context.view_layer.update()
    check(not bpy.data.libraries, 'no linked external Blender libraries')
    check(not bpy.data.cache_files, 'no external Alembic/cache files')
    check(not bpy.data.movieclips and not bpy.data.sounds, 'no external clips or audio')
    unpacked = [image.name for image in bpy.data.images
                if image.source in {'FILE', 'TILED', 'MOVIE', 'SEQUENCE'}
                and not (image.packed_file or len(image.packed_files))]
    check(not unpacked, 'all file images packed: ' + repr(unpacked))
    external = list(bpy.utils.blend_paths(absolute=True, packed=False))
    check(not external, 'no unpacked external file dependencies: ' + repr(external))
    packed = [image for image in bpy.data.images if image.packed_file or len(image.packed_files)]
    check(len(packed) >= (spec['images'] or 1), 'packed image count')
    visible = [obj for obj in bpy.context.scene.objects
               if obj.type == 'MESH' and not any(c.hide_render for c in obj.users_collection)]
    check(len(visible) == spec['objects'], 'visible source object count')
    triangles = sum(len(obj.data.polygons) for obj in visible)
    check(triangles == spec['triangles'], 'visible triangle count')
    if key == 'ember':
        check(bpy.context.scene.get('rock_texture_matching_is_inferred') is True,
              'scene identifies inferred rock matching')
        inferred = [obj for obj in visible if obj.get('rock_placement_id')]
        check(len(inferred) == 503 and all(obj.get('rock_material_restored') is False
                                         for obj in inferred), '503 explicitly inferred rocks')
    elif key == 'derail':
        inferred = [obj for obj in visible if obj.get('inferred_material_preview_only')]
        check(len(inferred) == 399 and all(obj.get('original_material_binding_verified') is False
                                         for obj in inferred), '399 explicitly inferred instances')
    else:
        inferred=[obj for obj in bpy.context.scene.objects if obj.get('placement_id')]
        check(len(inferred)==spec['source_placements'] and
              all(obj.get('inferred_material_preview_only') and obj.get('original_material_binding_verified') is False
                  for obj in inferred),'all additional source instances retain inference labels')
    bounds = {obj.name: used_world_bounds(obj) for obj in visible}
    packed_count = len(packed)
    # Read only the JSON chunk, not another copy of the large binary payload.
    with glb.open('rb') as handle:
        magic, version, length = struct.unpack('<4sII', handle.read(12))
        check((magic, version, length) == (b'glTF', 2, glb.stat().st_size), 'GLB envelope')
        size, kind = struct.unpack('<I4s', handle.read(8))
        check(kind == b'JSON', 'GLB JSON chunk')
        info = json.loads(handle.read(size))
    check(all('uri' not in entry for entry in info.get('buffers', [])), 'GLB embeds geometry')
    images = info.get('images', [])
    check((len(images) == spec['images'] if spec['images'] is not None else len(images)>0) and all('uri' not in image and 'bufferView' in image
                                             for image in images), 'GLB embeds all expected images')
    # Drop Python references before freeing the scene to keep memory bounded.
    del visible, inferred, packed
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(glb))
    bpy.context.view_layer.update()
    imported = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    check(len(imported) == len(bounds), 'GLB object round-trip')
    check({obj.name for obj in imported} == set(bounds), 'GLB object names')
    maximum = 0.0
    for obj in imported:
        error = float(np.abs(used_world_bounds(obj) - bounds[obj.name]).max())
        check(error < .003, 'GLB world bounds round-trip ' + obj.name)
        maximum = max(maximum, error)
    for relative, digest in protected.items():
        check(sha256(PROJECT_ROOT / relative) == digest, 'read-only file SHA256 ' + relative)
    report = {
        'model': key, 'blend_reopened': True, 'visible_objects': len(bounds),
        'triangles': triangles, 'packed_images': packed_count,
        'glb_embedded_images': len(images), 'glb_reimported': True,
        'max_world_bounds_difference_m': maximum,
        'no_external_file_dependencies': True, 'model_files_unchanged': True,
        'sha256': protected, 'original_material_binding_proven': False,
        'scope': 'Portability and preservation only; materials remain inferred.',
    }
    output = RESOURCES / 'retained-validation'
    output.mkdir(exist_ok=True)
    (output / (key + '.json')).write_text(json.dumps(report, indent=2), encoding='utf-8')
    print('RETAINED_MODEL_OK ' + json.dumps(report), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', required=True, choices=tuple(MODELS))
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    validate(args.model)
