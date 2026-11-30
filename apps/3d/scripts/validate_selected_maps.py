"""Reopen new white scenes and independently check source geometry and GLB.

This validates the conversion, not the completeness of a playable game level.
It never saves over a Blender project or touches the original backup.
"""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import sys

import bpy
import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parent))
from extract_selected_maps import MAPS,write_json
from project_paths import RESOURCES
from validate_cracked_detailed import alternate_ue_matrix,read_vertices,read_faces,used_world_bounds


def require(condition,label):
    if not condition:
        raise AssertionError(label)


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def validate(key):
    root=RESOURCES/'maps'/key;source=root/'source-data';out=root/'exports';raw=root/'plain-main'
    blend=out/(key+'-resource-white.blend');glb=out/(key+'-resource-white.glb')
    protected={p.name:hashlib.file_digest(p.open('rb'),'sha256').hexdigest() for p in (blend,glb)}
    extraction=read_json(raw/'report.json')['summary']
    require(extraction['plaintext_extraction_complete'] and extraction['failures']==0,'complete plaintext extraction')
    require(extraction['encrypted_records_extracted']==0,'encrypted records were not read')
    layout=read_json(source/'hlod-layout.json');manifest=read_json(source/'mesh-manifest.json')
    build=read_json(out/'build-report.json')
    packages={p['record']:p for p in read_json(raw/'package-metadata.json')['packages']}
    meshes={m['id']:m for m in manifest['meshes']}
    bpy.ops.wm.open_mainfile(filepath=str(blend))
    scene=bpy.context.scene
    require(scene.get('complete_game_level_restored') is False,'partial scene label retained')
    main=[o for o in scene.objects if o.get('source_mesh_id') and any(c.name=='02_SOURCE_MAIN_MAP_HLOD' for c in o.users_collection)]
    outside=[o for o in scene.objects if o.get('source_mesh_id') and o.get('outside_source_terrain_xy')]
    source_objects=[o for o in scene.objects if o.get('source_mesh_id')]
    require(len(source_objects)==len(layout['associations']),'all accepted source associations present')
    expected_entries={(a['id'],a['package_record'],a['component_export_index']):a for a in layout['associations']}
    require(len(expected_entries)==len(source_objects),'no duplicated source association keys')
    conversion=np.diag([.01,-.01,.01,1]);inverse=np.linalg.inv(conversion)
    maximum_matrix_error=0;checked_geometry=set();seen=set()
    for obj in source_objects:
        association_key=(obj['source_mesh_id'],obj['component_package_record'],obj['component_export_index'])
        require(association_key in expected_entries and association_key not in seen,'unique source object')
        seen.add(association_key);item=expected_entries[association_key];info=meshes[item['id']]
        geometry=np.load(source/info['geometry'],allow_pickle=False)
        require(np.array_equal(read_vertices(obj),geometry['vertices']),'source vertex coordinates '+obj.name)
        actual_faces=read_faces(obj)
        if obj.get('source_duplicate_triangles_omitted',0):
            # Independent set/multiplicity check: every retained face has its
            # original winding; only identical vertex-index sets are omitted.
            canonical=np.sort(geometry['faces'],axis=1)
            _,first=np.unique(canonical,axis=0,return_index=True);first.sort()
            require(np.array_equal(actual_faces,geometry['faces'][first]),'only exact duplicate triangles omitted')
            require(len(geometry['faces'])-len(actual_faces)==obj['source_duplicate_triangles_omitted'],'reported duplicate omission count')
        else:require(np.array_equal(actual_faces,geometry['faces']),'source triangle indices '+obj.name)
        if info['id'] not in checked_geometry:
            data=(raw/info['source']).read_bytes()
            require(hashlib.sha256(data).hexdigest()==info['source_sha256'],'native buffer SHA256')
            native=np.frombuffer(data,'<f4',count=info['vertex_count']*3,offset=info['vertex_offset']).reshape(-1,3).copy()
            native*=np.array([.01,-.01,.01],np.float32)
            indices=np.frombuffer(data,'<u4' if info['index_stride']==4 else '<u2',
                                  count=info['triangle_count']*3,offset=info['index_offset']).reshape(-1,3)
            require(np.array_equal(geometry['vertices'],native),'NPZ matches original native vertices')
            require(np.array_equal(geometry['faces'],indices[:,[0,2,1]]),'NPZ matches original native indices')
            checked_geometry.add(info['id'])
        package=packages[item['package_record']]
        component=package['exports'][item['component_export_index']-1]
        reference=next(p['value'].split('.')[0] for p in component['properties'] if p['name']=='StaticMesh')
        require(reference==item['candidate_asset_path'],'serialized component reference')
        independent=conversion@alternate_ue_matrix(package,item['component_export_index'])@inverse
        error=float(np.abs(np.asarray(obj.matrix_world)-independent).max())
        maximum_matrix_error=max(maximum_matrix_error,error)
        require(error<.001,'independent serialized component transform')
        require(not obj.modifiers,'no hidden geometry modifiers')
        if item['group']!=layout['main_group']:
            require(all(c.hide_render and c.hide_viewport for c in obj.users_collection),'variant remains isolated')
        if obj.get('outside_source_terrain_xy'):
            require(all(c.hide_render and c.hide_viewport for c in obj.users_collection),'outside-terrain object preserved hidden')
            require(item['group']==layout['main_group'],'outside-terrain source group')
    require(len(main)==build['main_map_hlod_objects'],'main visible HLOD object count')
    require(len(main)+len(outside)==layout['main_map_hlod_objects'],'all main-group HLODs retained')
    require(len(outside)==build.get('outside_terrain_hlod_objects_preserved_hidden',0),'reported outside-terrain object count')
    ground=[o for o in scene.objects if o.get('terrain_source')]
    require(len(ground)==build['terrain_tiles'],'terrain tile count')
    samples_checked=0;maximum_terrain_matrix_error=0
    if ground:
        field=np.load(source/'terrain-heightfield.npz',allow_pickle=False)
        heights=field['height_m'];xs=field['x_m'];ys=field['y_ue_m']
        step=build.get('terrain_preview_sample_spacing_m',int(ground[0]['source_sample_spacing_m']))
        coverage=np.zeros(heights[::step,::step].shape,np.uint8)
        report=read_json(source/'terrain-recovery-report.json')
        package=packages[report['source_component_record']]
        number=next(n for n,e in enumerate(package['exports'],1) if e['class']=='/Script/Landscape.CDLODComponent')
        independent=conversion@alternate_ue_matrix(package,number)@np.diag([1,-1,1,1])
        require(np.allclose(independent,field['matrix_blender'],rtol=0,atol=1e-6),'independent terrain matrix')
        for obj in ground:
            require(obj['source_sample_spacing_m']==step,'consistent terrain preview step')
            vertices=read_vertices(obj);faces=read_faces(obj)
            ix=np.rint(vertices[:,0]-xs[0]).astype(int);iy=np.rint(-vertices[:,1]-ys[0]).astype(int)
            require(np.all((ix>=0)&(ix<len(xs))&(iy>=0)&(iy<len(ys))),'terrain sample bounds')
            require(np.array_equal(vertices[:,0],xs[ix]) and np.array_equal(vertices[:,1],-ys[iy]),'terrain XY source samples')
            require(np.array_equal(vertices[:,2],heights[iy,ix]),'terrain Z source samples')
            require(np.all(ix%step==0) and np.all(iy%step==0),'preview subsampling step')
            require(np.array_equal(np.unique(ix),np.arange(ix.min(),ix.max()+1,step)),'tile X sample spacing')
            require(np.array_equal(np.unique(iy),np.arange(iy.min(),iy.max()+1,step)),'tile Y sample spacing')
            require(len(np.unique(np.c_[ix,iy],axis=0))==len(vertices),'tile has unique grid vertices')
            coverage[iy//step,ix//step]+=1;samples_checked+=len(vertices)
            triangles=vertices[faces]
            require(np.all(np.cross(triangles[:,1]-triangles[:,0],triangles[:,2]-triangles[:,0])[:,2]>0),'upward terrain face winding')
            require(len(faces)==2*(len(np.unique(ix))-1)*(len(np.unique(iy))-1),'complete tile faces')
            error=float(np.abs(np.asarray(obj.matrix_world)-independent).max())
            maximum_terrain_matrix_error=max(maximum_terrain_matrix_error,error)
            require(error<.001,'source terrain transform')
        require(coverage.min()>=1 and coverage.max()<=4,'complete preview grid, only shared boundary overlap')
        require(scene['terrain_holes_restored']==report['terrain_holes_restored'],'honest hole status')
        if report['native_hole_payload_bytes_preserved']:
            preserved=np.load(source/'terrain-native-hole-data.npz',allow_pickle=False)
            require(preserved['packed_bytes'].size==report['native_hole_payload_bytes_preserved'],'native hole data preserved')
        terrain_boxes=np.stack([used_world_bounds(o) for o in ground])
        terrain_xy=np.stack((terrain_boxes[:,0,:2].min(axis=0),terrain_boxes[:,1,:2].max(axis=0)))
        for obj in outside:
            bounds=used_world_bounds(obj)
            require(np.any(bounds[1,:2]<terrain_xy[0]) or np.any(bounds[0,:2]>terrain_xy[1]),'hidden object really lies outside terrain XY')
    visible=[o for o in scene.objects if o.type=='MESH' and not any(c.hide_render for c in o.users_collection)]
    require(len(visible)==len(main)+len(ground)==build['visible_mesh_objects'],'visible object count')
    require(sum(len(o.data.polygons) for o in visible)==build['triangles'],'scene face count')
    expected_bounds={o.name:used_world_bounds(o) for o in visible}
    duplicate_omissions=sum(o.get('source_duplicate_triangles_omitted',0) for o in source_objects)
    terrain_bounds_verified=report.get('stored_bounds_verified_for_nonhole_nondegenerate_patches',True) if ground else False
    terrain_bound_disagreements=len(report.get('nonhole_stored_bound_disagreements',[])) if ground else 0
    data=glb.read_bytes()
    require(struct.unpack_from('<4sII',data)==(b'glTF',2,len(data)),'GLB envelope')
    length,kind=struct.unpack_from('<I4s',data,12)
    require(kind==b'JSON','GLB JSON chunk')
    info=json.loads(data[20:20+length])
    require(all('uri' not in b for b in info.get('buffers',[])),'GLB embeds all geometry')
    require(not info.get('images') and not info.get('textures') and not info.get('cameras'),'white GLB has no external textures or cameras')
    nodes=[n for n in info['nodes'] if 'mesh' in n]
    require(len(nodes)==len(visible),'GLB main-map mesh count')
    triangles=sum(info['accessors'][p['indices']]['count']//3 for n in nodes for p in info['meshes'][n['mesh']]['primitives'])
    require(triangles==build['triangles'],'GLB triangle count')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(glb));bpy.context.view_layer.update()
    imported=[o for o in bpy.context.scene.objects if o.type=='MESH']
    require(len(imported)==len(expected_bounds),'GLB round-trip object count')
    maximum_bounds_error=0
    for obj in imported:
        require(obj.name in expected_bounds,'GLB source object name')
        error=float(np.abs(used_world_bounds(obj)-expected_bounds[obj.name]).max())
        maximum_bounds_error=max(maximum_bounds_error,error)
        require(error<.003,'GLB round-trip world bounds')
    for path in (blend,glb):
        require(hashlib.file_digest(path.open('rb'),'sha256').hexdigest()==protected[path.name],'model unchanged during read-only validation')
    result={'map':key,'blend_reopened':True,'native_meshes_exact':len(checked_geometry),
            'serialized_transforms_checked':len(source_objects),'max_transform_difference':maximum_matrix_error,
            'duplicate_source_triangles_omitted_in_preview':duplicate_omissions,
            'terrain_tiles_checked':len(ground),'terrain_vertices_checked':samples_checked,
            'max_terrain_transform_difference':maximum_terrain_matrix_error,
            'terrain_nonhole_stored_bounds_fully_verified':terrain_bounds_verified,
            'terrain_nonhole_stored_bound_disagreements':terrain_bound_disagreements,
            'native_holes_applied':bool(ground and report['terrain_holes_restored']),
            'main_map_objects':len(main),'mode_variants_not_exported':True,
            'outside_terrain_objects_preserved_hidden':len(outside),
            'glb_reimported':True,'glb_triangles':triangles,'glb_bytes':len(data),
            'max_glb_world_bounds_difference_m':maximum_bounds_error,'no_external_resource_dependencies':True,
            'model_files_unchanged':True,'model_sha256':protected,
            'complete_game_level_restored':False,'pc_map_parity_verified':False,
            'scope':'Source geometry, serialized transforms and export conversion, not full interiors, collision or navigation.'}
    write_json(out/'validation-report.json',result)
    print('MAP_VALIDATION_DONE '+json.dumps(result,ensure_ascii=False),flush=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--map',required=True,choices=tuple(MAPS))
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    validate(args.map)


if __name__=='__main__':main()
