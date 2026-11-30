"""Reopen and verify the PC white model, source bytes and glTF round trip.

Run Blender --background <trench-pc-white.blend> --python this_script.
Does not save or modify the delivered models.
"""
from contextlib import redirect_stdout
import hashlib
import argparse
import json
from pathlib import Path
import struct
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from project_paths import PROJECT_ROOT, RESOURCES
from validate_cracked_detailed import alternate_ue_matrix, read_faces, read_vertices, used_world_bounds

ROOT = RESOURCES / 'pc-1.101.37119.18/maps/trench'
SOURCE = ROOT / 'source-data'
OUT = ROOT / 'exports'
C = np.diag([.01, -.01, .01, 1])
CI = np.linalg.inv(C)


def main(textured=False,staging=False):
    global OUT
    if staging and not textured:raise ValueError('Only textured replacements use the staging directory')
    OUT=ROOT/('exports-light-staging' if staging else 'exports')
    stem='trench-pc-textured' if textured else 'trench-pc-white'
    report = json.loads((OUT / ('textured-build-report.json' if textured else 'build-report.json')).read_text('utf-8'))
    manifest = json.loads((SOURCE / 'mesh-manifest.json').read_text('utf-8'))
    assembly = json.loads((SOURCE / 'assembly-manifest.json').read_text('utf-8'))
    by_id = {m['id']: m for m in manifest['meshes']}
    placements = {p['id']: p for p in assembly['instances']}
    packages = {p['asset_path']: p for p in json.loads((ROOT / 'scene-packages.json').read_text('utf-8'))['packages']}
    native = {(x['package'], x['component']): x for x in assembly['native_instance_checks']}
    raw_packages, components = {}, {}
    assert Path(bpy.data.filepath).resolve() == (OUT / (stem+'.blend')).resolve()
    assert bpy.context.scene['source_platform'] == 'PC'
    assert not bpy.data.libraries
    packed_image_hashes=set()
    if textured:
        for image in bpy.data.images:
            if image.type in ('RENDER_RESULT','COMPOSITING'):continue
            assert image.packed_file is not None,('Unpacked dependency',image.name)
            digest=hashlib.sha256(image.packed_file.data).hexdigest()
            assert digest==image.get('packed_preview_sha256',image.get('decoded_png_sha256')),image.name
            profile=report.get('texture_preview_profile',{})
            if profile.get('id','').startswith('lightweight'):
                role=image['preview_role']
                limit=(profile['normal_max_pixels'] if role=='normal' else
                       profile['terrain_inner_pixels']+2*profile['terrain_gutter_pixels'] if role=='ground' else profile['albedo_max_pixels'])
                assert max(image.size)<=limit,(image.name,list(image.size),limit)
            packed_image_hashes.add(digest)
        assert len(packed_image_hashes)>100
        material_definitions=json.loads((ROOT/'material-data/mesh-material-slots.json').read_text('utf-8'))
        source_sections=json.loads((ROOT/'material-data/mesh-sections.json').read_text('utf-8'))['meshes']
        material_overrides={(p['package'],p['component']):p['materials'] for p in material_definitions['overrides']}
    else:assert not bpy.data.images
    checks = {}
    for mesh in bpy.data.meshes:
        ident = mesh.get('source_mesh_id')
        if not ident:
            continue
        info = by_id[ident]
        buffer = info['buffer']
        data = (ROOT / buffer['file']).read_bytes()
        assert hashlib.sha256(data).hexdigest() == buffer['sha256']
        vertices = np.frombuffer(data, '<f4', buffer['vertex_count']*3, buffer['vertex_offset']).reshape(-1,3).copy()
        vertices *= np.array([.01,-.01,.01], np.float32)
        faces = np.frombuffer(data, '<u4' if buffer['index_stride']==4 else '<u2',
                              buffer['triangle_count']*3, buffer['index_offset']).reshape(-1,3).astype(np.int32)
        obj = next(o for o in bpy.data.objects if o.type=='MESH' and o.data==mesh)
        actual_vertices, actual_faces = read_vertices(obj), read_faces(obj)
        assert np.array_equal(vertices, actual_vertices), info['asset']
        # Independently choose the first of each unoriented source triangle;
        # only exact duplicates/repeated-index faces may be absent in Blender.
        keys = np.sort(faces, axis=1)
        valid = np.all(keys[:,1:] != keys[:,:-1], axis=1)
        selected = np.flatnonzero(valid)
        _, first = np.unique(keys[valid], axis=0, return_index=True)
        selected = np.sort(selected[first])
        assert np.array_equal(actual_faces,faces[selected]), info['asset']
        prepared = np.load(SOURCE / info['geometry'], allow_pickle=False)
        assert np.array_equal(prepared['vertices'],vertices) and np.array_equal(prepared['faces'],faces)
        normals = prepared['normals']
        geometric = np.cross(vertices[actual_faces[:,1]]-vertices[actual_faces[:,0]],
                             vertices[actual_faces[:,2]]-vertices[actual_faces[:,0]])
        dot = np.sum(geometric * normals[actual_faces].mean(axis=1), axis=1)
        assert np.sum(dot>1e-7) > np.sum(dot< -1e-7), 'Inverted source surface: '+info['asset']
        assert mesh['packed_source_normals_applied']
        loops = mesh.uv_layers['SourceUV0'].data
        uv = np.empty(len(loops)*2,np.float32)
        loops.foreach_get('uv',uv)
        expected_uv=prepared['uvs'].copy()
        if textured:expected_uv[:,1]=1-expected_uv[:,1]
        assert np.array_equal(uv.reshape(-1,2),expected_uv[actual_faces.ravel()])
        if textured:
            expected_slots=np.zeros(len(faces),np.int32)
            for section in source_sections[ident]['sections']:
                begin=section['first_triangle'];expected_slots[begin:begin+section['triangles']]=section['slot']
            actual_slots=np.empty(len(mesh.polygons),np.int32);mesh.polygons.foreach_get('material_index',actual_slots)
            assert np.array_equal(actual_slots,expected_slots[selected])
        checks[ident] = True
    print('PC_SOURCE_GEOMETRY_VERIFIED',len(checks),flush=True)
    assert len(checks)==report['recovered_unique_meshes']==3691
    seen, visible, hidden, ground = set(), [], [], []
    maximum_matrix_error = 0.
    for obj in bpy.context.scene.objects:
        if obj.type!='MESH':
            continue
        assert not obj.modifiers
        ident = obj.get('source_instance_id')
        if not ident:
            assert obj.get('terrain_source')
            ground.append(obj)
            continue
        assert ident not in seen
        seen.add(ident)
        item = placements[ident]
        key = (item['package'],item['component'])
        if key not in components:
            components[key] = alternate_ue_matrix(packages[item['package']],item['component'])
        local = np.eye(4)
        if item['is_native_instance']:
            source = native[key]
            if item['package'] not in raw_packages:
                raw_packages[item['package']] = (ROOT / packages[item['package']]['export_file']).read_bytes()
            data = raw_packages[item['package']]
            offset = source['native_matrix_array_offset']
            stride,count = struct.unpack_from('<2i',data,offset)
            assert stride==64 and count==source['instance_count'] and 0<=item['instance']<count
            local = np.frombuffer(data,'<f4',16,offset+8+64*item['instance']).reshape(4,4).T
        expected = C @ components[key] @ local @ CI
        # A viewport-hidden collection is excluded from dependency evaluation
        # after reopen, so matrix_world may still be identity. All assembled
        # objects are roots; matrix_basis is the actual serialized transform.
        assert obj.parent is None
        error = float(np.max(np.abs(np.asarray(obj.matrix_basis)-expected)))
        maximum_matrix_error = max(maximum_matrix_error,error)
        assert error<.002,(ident,error)
        assert obj['source_asset_path']==item['asset'] and obj['source_platform']=='PC'
        assert obj.data['source_mesh_id']==item['mesh_id']
        is_hidden = any(c.hide_render or c.hide_viewport for c in obj.users_collection)
        assert is_hidden==(item['render_role']!='source_geometry')
        if textured and not is_hidden:
            slots=material_definitions['meshes'][item['mesh_id']]['material_slots']
            override=material_overrides.get(key,[])
            for slot in {s['slot'] for s in source_sections[item['mesh_id']]['sections']}:
                path=override[slot] if slot<len(override) and override[slot]!='None' else slots[slot]['MaterialInterface']
                assert obj.material_slots[slot].material['source_material_path']==path.split('.')[0]
        (hidden if is_hidden else visible).append(obj)
    assert seen==set(placements)
    assert len(visible)==report['visible_source_instances'] and len(hidden)==report['hidden_reference_instances']
    terrain = np.load(SOURCE / 'terrain-heightfield.npz', allow_pickle=False)
    h,x,y = terrain['height_m'],terrain['x_m'],terrain['y_ue_m']
    coverage = np.zeros(h[::2,::2].shape,np.uint8)
    for obj in ground:
        vertices, faces = read_vertices(obj), read_faces(obj)
        ix = np.rint(vertices[:,0]-x[0]).astype(int)
        iy = np.rint(-vertices[:,1]-y[0]).astype(int)
        assert np.all(ix%2==0) and np.all(iy%2==0)
        assert np.array_equal(vertices[:,2],h[iy,ix])
        coverage[iy//2,ix//2] += 1
        normal = np.cross(vertices[faces[:,1]]-vertices[faces[:,0]],vertices[faces[:,2]]-vertices[faces[:,0]])
        assert np.all(normal[:,2]>0)
        assert np.max(np.abs(np.asarray(obj.matrix_world)-terrain['matrix_blender']))<1e-6
    assert coverage.min()==1 and coverage.max()<=4
    assert len(ground)==report['terrain_tiles']==64
    objects = visible+ground
    expected_bounds = {o.name:used_world_bounds(o) for o in objects}
    expected_instance_bounds = {o['source_instance_id']:expected_bounds[o.name] for o in visible}
    totals = sum(len(o.data.polygons) for o in objects)
    assert totals==report['mesh_triangles_instanced']+report['terrain_triangles']
    print('PC_PLACEMENTS_TERRAIN_VERIFIED',len(seen),'max_error_m',maximum_matrix_error,flush=True)
    data = (OUT / (stem+'.glb')).read_bytes()
    assert struct.unpack_from('<4sII',data)==(b'glTF',2,len(data))
    length,kind = struct.unpack_from('<I4s',data,12)
    assert kind==b'JSON'
    gltf = json.loads(data[20:20+length])
    if textured:
        assert gltf.get('images') and gltf.get('textures')
        for image in gltf['images']:
            assert 'uri' not in image and image['mimeType'] in ('image/png','image/jpeg')
            view=gltf['bufferViews'][image['bufferView']]
            begin=28+length+view.get('byteOffset',0)
            if image['mimeType']=='image/png':assert data[begin:begin+8]==b'\x89PNG\r\n\x1a\n'
            else:assert data[begin:begin+3]==b'\xff\xd8\xff'
    else:assert not gltf.get('images') and not gltf.get('textures')
    assert not any(b.get('uri') for b in gltf.get('buffers',[]))
    mesh_nodes = [n for n in gltf['nodes'] if 'mesh' in n]
    assert len(mesh_nodes)==report['visible_mesh_objects']
    gltf_triangles = sum(gltf['accessors'][p['indices']]['count']//3 for n in mesh_nodes
                         for p in gltf['meshes'][n['mesh']]['primitives'])
    assert gltf_triangles==totals
    assert len(gltf['meshes'])<len(mesh_nodes), 'Linked instances unexpectedly expanded'
    hashes = {}
    for item in report['files']:
        path = PROJECT_ROOT / item['relative_path']
        assert path.stat().st_size==item['bytes']
        with path.open('rb') as handle:
            digest = hashlib.file_digest(handle,'sha256').hexdigest()
        assert digest==item['sha256']
        hashes[item['relative_path']] = digest
    bpy.ops.wm.read_factory_settings(use_empty=True)
    with (OUT / ('textured-import-validation-log.txt' if textured else 'import-validation-log.txt')).open('w', encoding='utf-8') as log, redirect_stdout(log):
        bpy.ops.import_scene.gltf(filepath=str(OUT / (stem+'.glb')))
    bpy.context.view_layer.update()
    imported = [o for o in bpy.context.scene.objects if o.type=='MESH']
    assert len(imported)==len(expected_bounds)
    imported_triangles = 0
    max_roundtrip_error = 0.
    for obj in imported:
        bounds = used_world_bounds(obj)
        ident = obj.get('source_instance_id')
        expected = expected_instance_bounds[ident] if ident else expected_bounds[obj.name]
        error = float(np.max(np.abs(bounds-expected)))
        max_roundtrip_error = max(max_roundtrip_error,error)
        assert error<.003,(obj.name,error)
        imported_triangles += len(obj.data.polygons)
    assert imported_triangles==totals
    if textured:
        assert bpy.data.images and all(i.packed_file for i in bpy.data.images if i.type not in ('RENDER_RESULT','COMPOSITING'))
    result = dict(source_platform='PC', map='堑壕战', blend_reopened=True,
                  named_source_meshes_checked=len(checks), source_instances_checked=len(seen),
                  source_geometry_byte_values_verified=True, source_normals_and_winding_cross_checked=True,
                  source_uv0_verified=True, alternate_quaternion_component_transforms_verified=True,
                  native_instance_matrix_bytes_verified=True, terrain_sample_coverage_verified=True,
                  maximum_transform_difference_m=maximum_matrix_error, glb_reimported=True,
                  glb_objects=len(imported), glb_triangles=totals, maximum_glb_roundtrip_bounds_error_m=max_roundtrip_error,
                  no_external_file_dependencies=True, shared_meshes_preserved=True,
                  native_terrain_holes_restored=False, textures_restored=textured, complete_game_level=False,
                  original_material_slots_verified=textured,source_component_material_overrides_verified=textured,
                  packed_source_image_hashes_checked=len(packed_image_hashes),complete_original_shader=False,
                  texture_preview_profile=report.get('texture_preview_profile'),
                  original_models_not_written=True, sha256=hashes)
    validation_name='textured-validation-report.json' if textured else 'validation-report.json'
    (OUT / validation_name).write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    registry = dict(source_platform='PC', map='堑壕战', files=report['files'],
                    catalog_files=[str((OUT/(stem+'.blend')).relative_to(PROJECT_ROOT).as_posix())],
                    validation_report=(OUT/validation_name).relative_to(PROJECT_ROOT).as_posix())
    if not staging:
        (RESOURCES/'pc-models-20261111.json').write_text(json.dumps(registry,ensure_ascii=False,indent=2),encoding='utf-8')
    print('PC_TRENCH_VALIDATION_DONE',json.dumps(result,ensure_ascii=False),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--textured',action='store_true')
    parser.add_argument('--staging',action='store_true')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    main(args.textured,args.staging)
