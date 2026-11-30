"""Reopen Derail detail variants; verify native geometry, UVs, poses and GLB.

Run with Blender for scene/round-trip checks. Run ordinary Python --images
to compare every embedded GLB image with the packed source PNG pixels.
"""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import sys

sys.dont_write_bytecode=True

import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parent))
from project_paths import RESOURCES
from extract_selected_maps import write_json

ROOT=RESOURCES/'maps/derail';SOURCE=ROOT/'detail-data';RAW=ROOT/'plain-main';OUT=ROOT/'exports-detailed'
VARIANTS={'white':'derail-detailed-white','textured':'derail-detailed-textured','inferred':'derail-detailed-inferred-preview'}


def require(value,message):
    if not value:raise AssertionError(message)


def glb_json(path):
    data=path.read_bytes();require(struct.unpack_from('<4sII',data)==(b'glTF',2,len(data)),'GLB envelope')
    length,kind=struct.unpack_from('<I4s',data,12);require(kind==b'JSON','GLB JSON block')
    info=json.loads(data[20:20+length]);size,kind=struct.unpack_from('<I4s',data,20+length)
    require(kind==b'BIN\x00','GLB binary block');return info,data[28+length:28+length+size]


def check_images(variant):
    import io
    from PIL import Image
    stem=VARIANTS[variant];info,binary=glb_json(OUT/(stem+'.glb'))
    mapping=json.loads((OUT/(variant+'-packed-image-sources.json')).read_text(encoding='utf-8'))
    sources={entry['name']:entry for entry in mapping['images']};checked=0
    for entry in info.get('images',[]):
        require('uri' not in entry and 'bufferView' in entry,'embedded image has no external URI')
        view=info['bufferViews'][entry['bufferView']];start=view.get('byteOffset',0)
        image=Image.open(io.BytesIO(binary[start:start+view['byteLength']])).convert('RGB')
        candidate=sources.get(entry['name']) or sources.get(entry['name']+'.png')
        require(candidate is not None,'GLB image name linked to packed source: '+entry['name'])
        source=Image.open(candidate['source']).convert('RGB')
        require(source.size==image.size,'GLB image dimensions')
        require(np.array_equal(np.asarray(source),np.asarray(image)),'GLB image RGB preserved: '+entry['name'])
        checked+=1
    result={'variant':variant,'glb_embedded_images_checked':checked,'max_rgb_pixel_difference':0,
            'no_external_image_dependencies':True,'scope':'Pixel identity, not verification of inferred material bindings.'}
    write_json(OUT/(variant+'-image-validation.json'),result);print(json.dumps(result),flush=True)


def check_scene(variant):
    import bpy
    from validate_cracked_detailed import read_vertices,read_faces,used_world_bounds,alternate_ue_matrix
    stem=VARIANTS[variant];blend=OUT/(stem+'.blend');glb=OUT/(stem+'.glb')
    additional=ROOT.name in ('fault','colosseum')
    build=json.loads((OUT/'inferred-preview-build-report.json').read_text(encoding='utf-8')) if additional else None
    digest_before=hashlib.file_digest(blend.open('rb'),'sha256').hexdigest()
    manifest=json.loads((SOURCE/'assembly-manifest.json').read_text(encoding='utf-8'))
    packages={p['record']:p for p in json.loads((RAW/'package-metadata.json').read_text(encoding='utf-8'))['packages']}
    entries={p['id']:p for p in manifest['placements']};definitions=manifest['mesh_definitions']
    arrays={};source_payloads={}
    for check in manifest['native_instance_arrays']:
        package=packages[check['package']];export=package['exports'][check['component']-1]
        if check['package'] not in source_payloads:source_payloads[check['package']]=(RAW/package['export_source']).read_bytes()
        data=source_payloads[check['package']];pos=check['native_matrix_array_offset'];count=check['instance_count']
        require(struct.unpack_from('<2i',data,pos)==(64,count),'native matrix array header')
        end=export['serial_offset']-package['header_size']+export['serial_size']
        require(export['native_offset']<=pos<pos+8+count*64<=end<=len(data),'native matrix array bounds')
        values=np.frombuffer(data,'<f4',count=count*16,offset=pos+8).reshape(count,4,4)
        require(np.isfinite(values).all() and np.allclose(values[:,:,3],[0,0,0,1],rtol=0,atol=1e-6),'native affine matrices')
        arrays[check['package'],check['component']]=values.transpose(0,2,1)
    bpy.ops.wm.open_mainfile(filepath=str(blend));scene=bpy.context.scene
    # Blender does not evaluate new objects in disabled viewport collections;
    # matrix_world there may be a stale identity until the collection is enabled.
    # Evaluate hidden source-library objects, then restore the saved visibility.
    disabled=[c for c in bpy.data.collections if c.hide_viewport]
    for collection in disabled:collection.hide_viewport=False
    bpy.context.view_layer.update()
    objects=[o for o in scene.objects if o.get('placement_id')]
    require(len(objects)==len(entries) and {o['placement_id'] for o in objects}==set(entries),'source placement set')
    checked=set();matrix_error=0;normal_agreement=[];conversion=np.diag([.01,-.01,.01,1]);ci=np.linalg.inv(conversion)
    for obj in objects:
        item=entries[obj['placement_id']];ident=item['mesh_id'];info=definitions[ident]
        package=packages[item['package_record']];component=alternate_ue_matrix(package,item['component_export_index'])
        if item['is_native_instance']:component=component@arrays[item['package_record'],item['component_export_index']][item['instance_index']]
        expected=conversion@component@ci;error=float(np.abs(np.asarray(obj.matrix_world)-expected).max());matrix_error=max(matrix_error,error)
        require(error<.001,'independent source pose '+obj.name+' '+json.dumps({'difference':error,'expected':expected.tolist(),'saved':np.asarray(obj.matrix_world).tolist()}))
        require(not obj.modifiers,'no hidden geometry modifiers')
        if ident in checked:continue
        geometry=np.load(SOURCE/info['geometry'],allow_pickle=False);attrs=np.load(SOURCE/info['attributes'],allow_pickle=False)
        vertices=read_vertices(obj);faces=read_faces(obj);canonical=np.sort(geometry['faces'],axis=1)
        good=np.all(canonical[:,1:]!=canonical[:,:-1],axis=1);indices=np.flatnonzero(good)
        _,first=np.unique(canonical[good],axis=0,return_index=True);indices=indices[np.sort(first)]
        expected_faces=geometry['faces'][indices][:,[0,2,1]]
        require(np.array_equal(vertices,geometry['vertices']),'native source vertices '+ident)
        require(np.array_equal(faces,expected_faces),'native CW conversion and only reported degenerate/duplicate omissions '+ident)
        raw=(RAW/info['source']).read_bytes()
        require(hashlib.sha256(raw).hexdigest()==info['source_sha256'],'original native mesh buffer SHA256')
        uv=np.empty((len(obj.data.loops),2),np.float32);obj.data.uv_layers['SOURCE_UV0'].uv.foreach_get('vector',uv.ravel())
        expected_uv=attrs['uv0'].copy();expected_uv[:,1]=1-expected_uv[:,1]
        require(np.array_equal(uv,expected_uv[faces.ravel()]),'source UV0 '+ident)
        if len(attrs['normals']):
            triangles=vertices[faces];cross=np.cross(triangles[:,1]-triangles[:,0],triangles[:,2]-triangles[:,0]);length=np.linalg.norm(cross,axis=1)
            valid=length>1e-5
            if valid.any():
                cos=np.sum(cross[valid]/length[valid,None]*attrs['normals'][faces[valid]].mean(axis=1),axis=1)
                normal_agreement.append(float(np.median(cos)))
                require(np.median(cos)>.1,'native normal orientation agrees with front faces '+ident)
        checked.add(ident)
    require(checked=={entry['mesh_id'] for entry in entries.values()},'all placed native source meshes retained, including hidden decals')
    for collection in disabled:collection.hide_viewport=True
    bpy.context.view_layer.update()
    terrain=[o for o in scene.objects if o.get('terrain_source')];field=np.load(ROOT/'source-data/terrain-heightfield.npz',allow_pickle=False)
    for obj in terrain:
        vertices=read_vertices(obj);x=np.rint(vertices[:,0]-field['x_m'][0]).astype(int);y=np.rint(-field['y_ue_m'][0]-vertices[:,1]).astype(int)
        require(np.array_equal(vertices[:,2],field['height_m'][y,x]),'source terrain unchanged')
    require(bpy.data.collections['REFERENCE_ORIGINAL_HLOD_HIDDEN'].hide_render,'old HLOD not duplicated')
    require(bpy.data.collections['DETAIL_DECAL_MESH'].hide_render,'unrecovered RVT decal meshes not white overlay rectangles')
    visible=[o for o in scene.objects if o.type=='MESH' and not any(c.hide_render for c in o.users_collection)]
    require(len(visible)==(build['visible_mesh_objects'] if additional else 4759),'visible object count')
    require(sum(len(o.data.polygons) for o in visible)==(build['triangles'] if additional else 3337055),'visible triangle count')
    packed=[]
    for image in bpy.data.images:
        if not image.packed_file:continue
        path=Path(bpy.path.abspath(image.filepath));require(path.exists(),'packed source file exists')
        require(hashlib.sha256(image.packed_file.data).hexdigest()==hashlib.sha256(path.read_bytes()).hexdigest(),'packed PNG bytes match source')
        packed.append({'name':image.name,'source':str(path)})
    if variant=='inferred':
        inferred=[o for o in objects if o.get('inferred_material_preview_only')]
        require(len(inferred)==(len(entries) if additional else 399) and all(o.get('original_material_binding_verified') is False for o in inferred),'inferred preview remains explicitly unverified')
    else:require(not any(o.get('inferred_material_preview_only') for o in objects),'no inferred custom material in source-bound scene')
    write_json(OUT/(variant+'-packed-image-sources.json'),{'images':packed})
    bounds={o.name:used_world_bounds(o) for o in visible};triangles=sum(len(o.data.polygons) for o in visible)
    info,_=glb_json(glb)
    require(not info.get('cameras') and all('uri' not in b for b in info['buffers']),'GLB geometry embedded, no cameras')
    bpy.ops.wm.read_factory_settings(use_empty=True);bpy.ops.import_scene.gltf(filepath=str(glb));bpy.context.view_layer.update()
    imported=[o for o in bpy.context.scene.objects if o.type=='MESH'];require(len(imported)==len(bounds),'GLB object round-trip')
    bounds_error=0
    for obj in imported:
        require(obj.name in bounds,'GLB object name linked');error=float(np.abs(used_world_bounds(obj)-bounds[obj.name]).max());bounds_error=max(bounds_error,error)
        require(error<.003,'GLB world bounds round-trip '+obj.name)
    require(hashlib.file_digest(blend.open('rb'),'sha256').hexdigest()==digest_before,'validation did not modify Blender project')
    report={'variant':variant,'blend_reopened':True,'native_source_meshes_checked':len(checked),'unplaced_source_meshes_in_library':len(set(definitions)-checked),'source_placements_checked':len(entries),
            'native_instance_arrays_checked':len(arrays),'max_independent_pose_difference':matrix_error,
            'source_uv0_checked':True,'native_normals_front_face_orientation_checked':True,
            'minimum_mesh_median_normal_agreement':min(normal_agreement),'terrain_tiles_checked':len(terrain),
            'visible_objects':len(bounds),'triangles':triangles,'packed_images_checked':len(packed),
            'glb_reimported':True,'max_world_bounds_difference_m':bounds_error,'model_file_unchanged':True,
            'complete_game_level_restored':False,'full_game_shader_restored':False,
            'inferred_bindings_are_not_declared_original':True,'blend_sha256':digest_before}
    write_json(OUT/(variant+'-scene-validation.json'),report);print('DETAIL_VALIDATION_DONE '+json.dumps(report),flush=True)


def main():
    global ROOT,SOURCE,RAW,OUT,VARIANTS
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--variant',required=True,choices=tuple(VARIANTS));parser.add_argument('--images',action='store_true')
    parser.add_argument('--map',choices=('derail','fault','colosseum'),default='derail')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else sys.argv[1:])
    ROOT=RESOURCES/'maps'/args.map;SOURCE=ROOT/'detail-data';RAW=ROOT/'plain-main';OUT=ROOT/'exports-detailed'
    if args.map!='derail':
        if args.variant!='inferred':raise ValueError('Additional maps only have an inferred output variant')
        VARIANTS={'inferred':args.map+'-detailed-inferred-preview'}
    if args.images:check_images(args.variant)
    else:check_scene(args.variant)


if __name__=='__main__':main()
