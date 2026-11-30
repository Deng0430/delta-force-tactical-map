"""Independent reopened-project and round-trip export checks for expanded scene."""
import json
from pathlib import Path
import struct
import sys

import bpy
import numpy as np

BASE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(Path(__file__).resolve().parent))
from validate_cracked_detailed import read_vertices,read_faces,used_world_bounds,alternate_ue_matrix
OUT=BASE/'resources'/'exports-cracked-detailed-v2'
RAW=BASE/'resources'/'backup-20261109111225'/'plain-chunk82'
OLD=BASE/'resources'/'cracked-source-data'


def main():
    manifest=json.loads((OUT/'assembly-manifest.json').read_text())
    build=json.loads((OUT/'build-report.json').read_text())
    entries={r['id']:r for r in manifest['instances']}
    meshes={m['id']:m for m in json.loads((OUT/'mesh-manifest.json').read_text())['meshes']}
    old_meshes={m['source']:m for m in json.loads((OLD/'mesh-manifest.json').read_text())['meshes']}
    packages={p['record']:p for p in json.loads((RAW/'package-metadata.json').read_text())['packages']}
    arrays={(r['package'],r['component']):r for r in manifest['native_instance_array_checks']}
    assert len(arrays)==len(manifest['native_instance_array_checks'])==400
    height=np.load(OLD/'terrain-heightfield.npz')['height_m']
    native_data={}
    conversion=np.diag([.01,-.01,.01,1])
    ci=np.linalg.inv(conversion)
    array_matrices={}
    guid_verified=0
    for key,check in arrays.items():
        package=packages[key[0]]
        export=package['exports'][key[1]-1]
        if package['record'] not in native_data:
            native_data[package['record']]=(RAW/package['export_source']).read_bytes()
        data=native_data[package['record']]
        offset=check['native_matrix_array_offset']
        count=check['instance_count']
        end=export['serial_offset']-package['header_size']+export['serial_size']
        assert export['native_offset']<=offset<offset+8+count*64<=end<=len(data)
        assert struct.unpack_from('<ii',data,offset)==(64,count)
        properties={p['name']:p for p in export.get('properties',[])}
        if 'PerInstanceBuildDataIds' in properties:
            guid_count=struct.unpack_from('<i',data,properties['PerInstanceBuildDataIds']['data_offset'])[0]
            assert count==guid_count==check['per_instance_guid_count']
            guid_verified+=1
        else:
            assert check['per_instance_guid_count'] is None
        matrices=np.frombuffer(data,dtype='<f4',count=count*16,offset=offset+8).reshape(count,4,4)
        assert np.isfinite(matrices).all()
        assert np.allclose(matrices[:,:,3],[0,0,0,1],atol=1e-6,rtol=0)
        axes=matrices[:,:3,:3].astype(np.float64)
        scales=np.linalg.norm(axes,axis=2)
        assert np.all((scales>=.001)&(scales<=100))
        unit=axes/scales[:,:,None]
        assert np.max(np.abs(unit@unit.transpose(0,2,1)-np.eye(3)))<.002
        array_matrices[key]=matrices.transpose(0,2,1)
    instances_checked={key:set() for key in arrays}
    fine=[o for o in bpy.context.scene.objects if o.get('placement_id')]
    assert len(fine)==len(entries)==3243
    assert {o['placement_id'] for o in fine}==set(entries)
    mesh_checked=set()
    max_matrix_error=0
    expected_bounds={}
    visible=[o for o in bpy.context.scene.objects if o.type=='MESH' and not any(c.hide_render for c in o.users_collection)]
    for obj in fine:
        item=entries[obj['placement_id']]
        info=meshes[item['mesh_id']]
        if info['id'] not in mesh_checked:
            source=np.load(OUT/info['geometry'])
            assert np.array_equal(read_vertices(obj),source['vertices'])
            assert np.array_equal(read_faces(obj),source['faces'])
            mesh_checked.add(info['id'])
        package=packages[item['package_record']]
        expected=alternate_ue_matrix(package,item['component_export_index'])
        if item['is_native_instance']:
            key=(item['package_record'],item['component_export_index'])
            assert 0<=item['instance_index']<arrays[key]['instance_count']
            assert item['instance_index'] not in instances_checked[key]
            instances_checked[key].add(item['instance_index'])
            matrix=array_matrices[key][item['instance_index']]
            expected=expected@matrix
        expected=conversion@expected@ci
        error=float(np.abs(np.asarray(obj.matrix_world)-expected).max())
        max_matrix_error=max(max_matrix_error,error)
        assert error<.001,(item['id'],error)
        assert not obj.modifiers
    assert all(len(instances_checked[key])==check['instance_count'] for key,check in arrays.items())
    ground_count=rock_count=0
    coverage=np.zeros((1009,1009),dtype=np.uint8)
    for obj in visible:
        if obj.get('terrain_source'):
            vertices=read_vertices(obj)
            faces=read_faces(obj)
            x=np.rint(vertices[:,0]).astype(int)
            iy=np.rint(2016-vertices[:,1]).astype(int)
            assert np.array_equal(vertices[:,2],height[iy,x])
            assert np.all(x%2==0) and np.all(iy%2==0)
            coverage[iy//2,x//2]+=1
            tri=vertices[faces]
            assert np.all(np.cross(tri[:,1]-tri[:,0],tri[:,2]-tri[:,0])[:,2]>0)
            ground_count+=1
        elif not obj.get('placement_id'):
            assert '_Rock_' in obj['candidate_asset_path']
            src=np.load(OLD/old_meshes[obj['source_record']]['geometry'])
            assert np.array_equal(read_vertices(obj),src['vertices'])
            assert np.array_equal(read_faces(obj),src['faces'])
            rock_count+=1
        expected_bounds[obj.name]=used_world_bounds(obj)
    assert coverage.min()==1 and ground_count==64 and rock_count==40
    hidden=bpy.data.collections['REFERENCE_COMPLETE_COARSE_HLOD_HIDDEN']
    assert hidden.hide_render and hidden.hide_viewport and len(hidden.objects)==58
    for obj in hidden.objects:
        src=np.load(OLD/old_meshes[obj['source_record']]['geometry'])
        assert np.array_equal(read_vertices(obj),src['vertices'])
        assert np.array_equal(read_faces(obj),src['faces'])
    assert len(visible)==build['visible_mesh_objects']==3347
    data=(OUT/'cracked-complete-buildings-v2.glb').read_bytes()
    assert struct.unpack_from('<4sII',data)==(b'glTF',2,len(data))
    length,kind=struct.unpack_from('<I4s',data,12)
    assert kind==b'JSON'
    info=json.loads(data[20:20+length])
    nodes=[info['nodes'][i] for i in info['scenes'][info.get('scene',0)]['nodes'] if 'mesh' in info['nodes'][i]]
    assert len(nodes)==len(visible)
    triangles=sum(info['accessors'][p['indices']]['count']//3 for n in nodes for p in info['meshes'][n['mesh']]['primitives'])
    assert triangles==build['triangles']
    assert not info.get('images') and not info.get('textures') and not info.get('cameras')
    bpy.context.scene.render.filepath=str(OUT/'reopened-verified-city.png')
    bpy.ops.render.render(write_still=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(OUT/'cracked-complete-buildings-v2.glb'))
    bpy.context.view_layer.update()
    imported=[o for o in bpy.context.scene.objects if o.type=='MESH']
    assert len(imported)==len(expected_bounds)
    error=0
    for obj in imported:
        assert obj.name in expected_bounds
        diff=float(np.max(np.abs(used_world_bounds(obj)-expected_bounds[obj.name])))
        error=max(error,diff)
        assert diff<.002,(obj.name,diff)
    result={'blend_reopened':True,'unique_near_meshes_source_exact':len(mesh_checked),
            'original_component_and_instance_transforms_checked':len(fine),'native_instance_arrays_verified':len(arrays),
            'native_arrays_with_guid_count_crosscheck':guid_verified,
            'native_arrays_without_guid_metadata_structurally_checked':len(arrays)-guid_verified,
            'native_instances_checked':sum(len(v) for v in instances_checked.values()),
            'max_matrix_element_difference':max_matrix_error,'source_ground_tiles_verified':ground_count,
            'terrain_missing_samples':int((coverage==0).sum()),'terrain_normals_upward':True,
            'rock_hlod_source_exact':rock_count,'coarse_building_shells_visible':0,'reference_meshes_preserved':58,
            'glb_mesh_objects':len(imported),'glb_triangles':triangles,'glb_bytes':len(data),
            'glb_reimported':True,'max_glb_world_bounds_difference_m':error,
            'scene_isolation_checked':True,'no_textures_or_cameras_exported':True,
            'scope':'Source buffers and original serialized transforms, not complete game state/navigation fidelity'}
    (OUT/'validation-report.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps(result,indent=2),flush=True)


if __name__=='__main__':
    main()
