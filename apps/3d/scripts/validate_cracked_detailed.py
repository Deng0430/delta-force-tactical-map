"""Reopen the delivered file and independently check source geometry/placement."""
import json
import math
from pathlib import Path
import struct

import bpy
import numpy as np
from mathutils import Quaternion
from mathutils import Vector

BASE = Path(__file__).resolve().parents[1]
OUT = BASE / 'resources' / 'exports-cracked-detailed-v1'
OLD = BASE / 'resources' / 'exports-cracked'
SOURCE = BASE / 'resources' / 'backup-20261109111225' / 'plain-chunk82'


def read_vertices(obj):
    values = np.empty(len(obj.data.vertices)*3, dtype=np.float32)
    obj.data.vertices.foreach_get('co', values)
    return values.reshape(-1, 3)


def read_faces(obj):
    indices = np.empty(len(obj.data.loops), dtype=np.int32)
    obj.data.loops.foreach_get('vertex_index', indices)
    assert len(indices) == len(obj.data.polygons)*3
    return indices.reshape(-1, 3)


def used_world_bounds(obj):
    # Exporters legitimately discard now-unreferenced HLOD vertices after masks.
    # Compare rendered geometry, not Blender's bounds including unused vertices.
    points = read_vertices(obj)[np.unique(read_faces(obj))]
    matrix = np.asarray(obj.matrix_world)
    points = points @ matrix[:3,:3].T + matrix[:3,3]
    return np.stack((points.min(axis=0),points.max(axis=0)))


def alternate_ue_matrix(package, index):
    props = {p['name']:p for p in package['exports'][index-1]['properties']}
    # Independent quaternion route rather than the generator's Euler matrix.
    p, y, r = np.radians(props.get('RelativeRotation', {}).get('value', [0, 0, 0]))/2
    sp, cp, sy, cy, sr, cr = math.sin(p), math.cos(p), math.sin(y), math.cos(y), math.sin(r), math.cos(r)
    quat = Quaternion((cr*cp*cy+sr*sp*sy, cr*sp*sy-sr*cp*cy, -cr*sp*cy-sr*cp*sy, cr*cp*sy-sr*sp*cy))
    result = np.eye(4)
    result[:3,:3] = np.asarray(quat.to_matrix()) @ np.diag(props.get('RelativeScale3D', {}).get('value',[1,1,1]))
    result[:3,3] = props.get('RelativeLocation', {}).get('value',[0,0,0])
    parent = props.get('AttachParent', {}).get('reference_index',0)
    if parent:
        assert parent > 0
        result = alternate_ue_matrix(package, parent) @ result
    return result


def main():
    report = json.loads((OUT / 'detailed-build-report.json').read_text(encoding='utf-8'))
    manifest = json.loads((OLD / 'mesh-manifest.json').read_text(encoding='utf-8'))
    sources = {m['source']:m for m in manifest['meshes']}
    package_list = json.loads((SOURCE / 'package-metadata.json').read_text(encoding='utf-8'))['packages']
    packages = {p['record']:p for p in package_list}
    height = np.load(OUT / 'terrain-heightfield.npz')['height_m']
    coverage = np.zeros((1009,1009), dtype=np.uint8)
    visible_meshes = [o for o in bpy.context.scene.objects if o.type=='MESH' and not any(c.hide_render for c in o.users_collection)]
    assert len(visible_meshes)==report['mesh_objects']
    terrain_n, fine_n, source_n, triangles = 0, 0, 0, 0
    max_transform_error, min_normal_z = 0, 1
    for obj in visible_meshes:
        vertices = read_vertices(obj)
        faces = read_faces(obj)
        triangles += len(faces)
        assert np.isfinite(vertices).all() and faces.min()>=0 and faces.max()<len(vertices)
        assert not obj.modifiers
        if obj.get('terrain_source'):
            x, iy = np.rint(vertices[:,0]).astype(int), np.rint(2016-vertices[:,1]).astype(int)
            assert np.array_equal(vertices[:,2], height[iy,x])
            assert np.all(x%2==0) and np.all(iy%2==0)
            coverage[iy//2,x//2] += 1
            tri = vertices[faces]
            normal = np.cross(tri[:,1]-tri[:,0],tri[:,2]-tri[:,0])
            assert np.all(normal[:,2]>0)
            min_normal_z = min(min_normal_z,float((normal[:,2]/np.linalg.norm(normal,axis=1)).min()))
            terrain_n += 1
        else:
            source = np.load(OLD / sources[obj['source_record']]['geometry'])
            assert np.array_equal(vertices, source['vertices'])
            source_n += 1
            if obj.get('placement_source_package'):
                assert np.array_equal(faces,source['faces'])
                expected = alternate_ue_matrix(packages[obj['placement_source_package']],obj['placement_component_index'])
                conversion = np.diag([.01,-.01,.01,1])
                expected = conversion @ expected @ np.linalg.inv(conversion)
                error = float(np.abs(np.asarray(obj.matrix_world)-expected).max())
                max_transform_error = max(max_transform_error,error)
                assert error < .0002
                fine_n += 1
            else:
                assert len(faces)+obj['hlod_masked_triangle_count']==len(source['faces'])
                # Retained triangles must be an ordered exact subset, no new faces.
                original = {tuple(f) for f in source['faces'].tolist()}
                assert all(tuple(f) in original for f in faces.tolist())
                assert np.array_equal(np.asarray(obj.matrix_world),np.eye(4))
    assert coverage.min()==1 and coverage.max()<=4
    assert terrain_n==64 and fine_n==report['fine_building_instances'] and triangles==report['triangles']
    hidden = bpy.data.collections['REFERENCE_ORIGINAL_HLOD_HIDDEN']
    assert hidden.hide_render and hidden.hide_viewport and len(hidden.objects)==56
    for obj in hidden.objects:
        source = np.load(OLD / sources[obj['source_record']]['geometry'])
        assert np.array_equal(read_vertices(obj),source['vertices'])
        assert np.array_equal(read_faces(obj),source['faces'])
    data = (OUT / 'cracked-terrain-and-detail.glb').read_bytes()
    assert struct.unpack_from('<4sII',data)==(b'glTF',2,len(data))
    length,kind = struct.unpack_from('<I4s',data,12)
    assert kind==b'JSON'
    gltf = json.loads(data[20:20+length])
    scene_nodes = gltf['scenes'][gltf.get('scene',0)]['nodes']
    mesh_nodes = [gltf['nodes'][i] for i in scene_nodes if 'mesh' in gltf['nodes'][i]]
    assert len(mesh_nodes)==len(visible_meshes) and not gltf.get('images') and not gltf.get('textures')
    exported_triangles = sum(gltf['accessors'][p['indices']]['count']//3 for n in mesh_nodes
                             for p in gltf['meshes'][n['mesh']]['primitives'])
    assert exported_triangles==triangles
    for name in ('terrain-overview.png','terrain-top.png','city-detailed.png','city-before.png',
                 'detail-office.png','detail-apartment.png','detail-hotel.png'):
        assert (OUT/name).read_bytes().startswith(b'\x89PNG\r\n\x1a\n')
    bpy.context.scene.render.filepath = str(OUT/'reopened-city.png')
    bpy.ops.render.render(write_still=True)
    expected_bounds = {}
    for obj in visible_meshes:
        expected_bounds[obj.name] = used_world_bounds(obj)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(OUT/'cracked-terrain-and-detail.glb'))
    bpy.context.view_layer.update()
    imported = [o for o in bpy.context.scene.objects if o.type=='MESH']
    assert len(imported)==len(expected_bounds)
    max_glb_bound_error = 0
    for obj in imported:
        assert obj.name in expected_bounds
        bounds = used_world_bounds(obj)
        error = float(np.abs(bounds-expected_bounds[obj.name]).max())
        max_glb_bound_error = max(max_glb_bound_error,error)
        assert error < .001, (obj.name,error)
    result = {'blend_reopened':True,'terrain_tiles':terrain_n,'terrain_source_grid_samples_verified':int(coverage.size),
              'terrain_missing_samples':int((coverage==0).sum()),'terrain_faces_point_upward':True,
              'min_terrain_face_unit_normal_z':min_normal_z,'visible_source_meshes_exact_vertex_match':source_n,
              'fine_instances_original_faces_verified':fine_n,'max_component_matrix_difference':max_transform_error,
              'original_hlod_preserved':56,'glb_visible_mesh_objects':len(mesh_nodes),'glb_triangles':exported_triangles,
              'glb_bytes':len(data),'no_game_textures_embedded':True,'no_gallery_or_hidden_reference_in_glb':True,
              'glb_independently_reimported':True,'glb_max_world_bounds_difference_m':max_glb_bound_error,
              'complete_level':False,'scope':'Source geometry, serialized transforms, terrain grid, export isolation; not whole-map gameplay precision'}
    (OUT/'detailed-validation-report.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps(result,indent=2),flush=True)


if __name__=='__main__':
    main()
