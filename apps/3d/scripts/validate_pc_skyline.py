"""Reopen/check the Skyline blend, or independently audit its binary GLB."""
import argparse
import collections
import hashlib
import io
import json
from pathlib import Path
import struct
import sys

import numpy as np

sys.path.insert(0,str(Path(__file__).resolve().parent))
from pc_skyline_common import ROOT,SOURCE,WORK,EXPORT,PROFILE,NAME
from pc_model_material_bindings import effective_material_paths

MODEL_STEM='skyline-pc-textured'


def write(name,data):
    (EXPORT/name).write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')


def catalogue_fingerprints():
    files={'mesh':SOURCE/'mesh-manifest.json','assembly':SOURCE/'assembly-manifest.json',
           'material_slots':WORK/'mesh-material-slots.json','sections':WORK/'mesh-sections.json',
           'portable_materials':WORK/'preview-light/portable-materials.json'}
    return {name:hashlib.sha256(path.read_bytes()).hexdigest() for name,path in files.items()}


def blend():
    import bpy
    scene=bpy.context.scene
    assert scene.get('map_label')==NAME and scene.get('source_platform')=='PC'
    assert scene.unit_settings.system=='METRIC' and scene.unit_settings.scale_length==1
    assembly_report=json.loads((SOURCE/'assembly-manifest.json').read_text('utf-8'))
    assembly=assembly_report['instances']
    definitions=json.loads((WORK/'mesh-material-slots.json').read_text('utf-8'))
    component_overrides={(o['package'],o['component']):o['materials'] for o in definitions['overrides']}
    expected={i for i,item in enumerate(assembly) if item['render_role']=='source_geometry'}
    seen=set();batches=0;worst=0;expected_counts={}
    for obj in scene.objects:
        if not obj.get('source_instance_count'):continue
        batches+=1;n=obj['source_instance_count'];seen_rows=np.empty(n,np.int32)
        obj.data.attributes['source_assembly_row'].data.foreach_get('value',seen_rows)
        value=np.empty(n*16,np.float32);obj.data.attributes['source_transform'].data.foreach_get('value',value)
        matrices=value.reshape(n,4,4).transpose(0,2,1)
        source=np.array([assembly[i]['matrix_blender'] for i in seen_rows])
        error=float(np.max(np.abs(matrices-source)));assert error<.0002,(obj.name,error)
        worst=max(worst,error);assert not(seen & set(seen_rows));seen.update(map(int,seen_rows))
        modifier=next(m for m in obj.modifiers if m.type=='NODES')
        socket=next(s for s in modifier.node_group.interface.items_tree if getattr(s,'name','')=='Source')
        prototype=getattr(modifier.properties.inputs,socket.identifier).value if hasattr(modifier,'properties') else modifier[socket.identifier]
        expected_materials=json.loads(obj['source_materials_json'])
        assert all(list(effective_material_paths(assembly[int(row)],definitions,component_overrides))==expected_materials
                   for row in seen_rows),('Effective inherited material binding',obj.name)
        assert [m.get('source_material_path') for m in prototype.data.materials]==expected_materials,obj.name
        expected_counts[obj.name]=n
    assert seen==expected,(len(seen),len(expected))
    supplemental=set(assembly_report.get('supplemental_blueprint_instances',[]))
    supplemental_rows={i for i,item in enumerate(assembly) if item['id'] in supplemental and item['render_role']=='source_geometry'}
    assert supplemental_rows<=seen
    evaluated=collections.Counter()
    depsgraph=bpy.context.evaluated_depsgraph_get()
    for item in depsgraph.object_instances:
        if item.is_instance and item.parent:
            parent=item.parent.original
            if parent.name in expected_counts:evaluated[parent.name]+=1
    assert dict(evaluated)==expected_counts,(sum(evaluated.values()),sum(expected_counts.values()))
    library={m['id']:m for m in json.loads((SOURCE/'mesh-manifest.json').read_text('utf-8'))['meshes']}
    sections=json.loads((WORK/'mesh-sections.json').read_text('utf-8'))['meshes']
    geometry_checks=0
    for mesh in bpy.data.meshes:
        ident=mesh.get('source_mesh_id')
        if not ident:continue
        source=np.load(SOURCE/library[ident]['geometry'],allow_pickle=False)
        positions=np.empty(len(mesh.vertices)*3,np.float32);mesh.vertices.foreach_get('co',positions)
        assert np.array_equal(positions.reshape(-1,3),source['vertices']),ident
        from build_pc_trench import clean_faces
        faces,_=clean_faces(source['faces'])
        indices=np.empty(len(mesh.loops),np.int32);mesh.loops.foreach_get('vertex_index',indices)
        assert np.array_equal(indices,faces.ravel()),ident
        raw=source['faces'];keys=np.sort(raw,axis=1);valid=np.all(keys[:,1:]!=keys[:,:-1],axis=1)
        selected=np.flatnonzero(valid);_,first=np.unique(keys[valid],axis=0,return_index=True);selected=np.sort(selected[first])
        expected_slots=np.zeros(len(raw),np.int32)
        for section in sections[ident]['sections']:
            start=section['first_triangle'];expected_slots[start:start+section['triangles']]=section['slot']
        actual_slots=np.empty(len(mesh.polygons),np.int32);mesh.polygons.foreach_get('material_index',actual_slots)
        assert np.array_equal(actual_slots,expected_slots[selected]),('Source section material index',ident)
        uv=np.empty(len(mesh.loops)*2,np.float32);mesh.uv_layers['SourceUV0'].data.foreach_get('uv',uv)
        expected_uv=source['uvs'][faces.ravel()].copy();expected_uv[:,1]=1-expected_uv[:,1]
        assert np.array_equal(uv.reshape(-1,2),expected_uv),ident
        geometry_checks+=1
    image_checks=[]
    for img in bpy.data.images:
        if img.source not in ('FILE','TILED'):continue
        assert img.packed_file,img.name
        contents=img.packed_file.data;digest=hashlib.sha256(contents).hexdigest()
        assert digest==img['packed_sha256']
        limit=PROFILE['normal_max_pixels'] if img.get('normal_texture') else 260 if 'ground' in img.filepath.replace('\\','/').lower() else 256
        assert max(img.size)<=limit,(img.name,list(img.size),limit)
        image_checks.append(dict(name=img.name,size=list(img.size),sha256=digest))
    assert len(image_checks)>100 and not bpy.data.libraries
    path=EXPORT/(MODEL_STEM+'.blend')
    with path.open('rb') as handle:digest=hashlib.file_digest(handle,'sha256').hexdigest()
    write('blend-validation-report.json',dict(map=NAME,source_platform='PC',blend_reopened=True,
          no_external_file_dependencies=True,packed_images_checked=len(image_checks),image_checks=image_checks,
          matrix_batches_checked=batches,source_instances_checked=len(seen),
          source_mesh_geometry_uv_checked=geometry_checks,
          evaluated_instances_checked=sum(evaluated.values()),maximum_matrix_float32_difference=worst,
          blueprint_default_structure_instances_checked=len(supplemental_rows),
          source_catalogue_sha256=catalogue_fingerprints(),
          profile=PROFILE,original_models_not_written=True,bytes=path.stat().st_size,sha256=digest))
    print('SKYLINE_BLEND_VALIDATED',len(seen),'instances',len(image_checks),'packed images',flush=True)


def glb():
    from PIL import Image
    path=EXPORT/(MODEL_STEM+'.glb')
    with path.open('rb') as handle:
        magic,version,total=struct.unpack('<III',handle.read(12));assert magic==0x46546c67 and version==2 and total==path.stat().st_size
        length,kind=struct.unpack('<II',handle.read(8));assert kind==0x4e4f534a
        doc=json.loads(handle.read(length));size,kind=struct.unpack('<II',handle.read(8));assert kind==0x004e4942
        binary_offset=handle.tell();assert binary_offset+size==total
    binary=np.memmap(path,'u1','r',offset=binary_offset,shape=(size,))
    assert len(doc['buffers'])==1 and doc['buffers'][0]['byteLength']==size and 'uri' not in doc['buffers'][0]
    for view in doc['bufferViews']:assert 0<=view.get('byteOffset',0)<=size-view['byteLength']
    dtype={5120:'i1',5121:'u1',5122:'<i2',5123:'<u2',5125:'<u4',5126:'<f4'}
    widths={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4,'MAT4':16}
    def accessor(index):
        a=doc['accessors'][index];v=doc['bufferViews'][a['bufferView']]
        start=v.get('byteOffset',0)+a.get('byteOffset',0);dt=np.dtype(dtype[a['componentType']]);width=widths[a['type']]
        stride=v.get('byteStride',width*dt.itemsize)
        assert a['count']>0 and (a['count']-1)*stride+width*dt.itemsize<=v['byteLength']
        result=np.ndarray((a['count'],width),dtype=dt,buffer=binary,offset=start,strides=(stride,dt.itemsize))
        if a.get('normalized'):result=result.astype(np.float32)/(127 if a['componentType']==5120 else 255)
        return result
    for i in range(len(doc['accessors'])):accessor(i)
    for image in doc['images']:
        assert 'uri' not in image
        v=doc['bufferViews'][image['bufferView']];start=v.get('byteOffset',0);data=bytes(binary[start:start+v['byteLength']])
        assert hashlib.sha256(data).hexdigest()==image.get('extras',{}).get('sha256')
        with Image.open(io.BytesIO(data)) as im:assert max(im.size)<=260
    library={m['id']:m for m in json.loads((SOURCE/'mesh-manifest.json').read_text('utf-8'))['meshes']}
    seen_mesh=set()
    for mesh in doc['meshes']:
        ident=mesh.get('extras',{}).get('source_mesh_id')
        for primitive in mesh['primitives']:
            position=accessor(primitive['attributes']['POSITION']);indices=accessor(primitive['indices']).ravel()
            assert indices.max()<len(position) and indices.min()>=0 and len(indices)%3==0
            assert np.isfinite(position).all()
            if ident and ident not in seen_mesh:
                source=np.load(SOURCE/library[ident]['geometry'],allow_pickle=False)
                assert np.array_equal(position,source['vertices'])
                assert np.array_equal(accessor(primitive['attributes']['TEXCOORD_0']),source['uvs'])
                seen_mesh.add(ident)
    assembly_report=json.loads((SOURCE/'assembly-manifest.json').read_text('utf-8'))
    assembly=assembly_report['instances'];seen=set();worst=0
    for node in doc['nodes']:
        ext=node.get('extensions',{}).get('EXT_mesh_gpu_instancing')
        if ext:
            a=ext['attributes'];t=accessor(a['TRANSLATION']);q=accessor(a['ROTATION']);scale=accessor(a['SCALE'])
            rows=node['extras']['source_assembly_rows'];assert len(rows)==len(t)==len(q)==len(scale)
            x,y,z,w=q.T;mat=np.zeros((len(t),4,4));mat[:,3,3]=1
            mat[:,:3,:3]=np.stack((1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w),
                                   2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w),
                                   2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)),axis=1).reshape(-1,3,3)*scale[:,None,:]
            mat[:,:3,3]=t
            source=np.array([assembly[i]['matrix_blender'] for i in rows]);error=float(np.max(np.abs(mat-source)))
            worst=max(worst,error);assert error<.0003,error
            assert not(seen & set(rows));seen.update(rows)
        elif 'source_assembly_row' in node.get('extras',{}):
            row=node['extras']['source_assembly_row'];assert row not in seen;seen.add(row)
            assert np.array_equal(np.array(node['matrix']).reshape(4,4).T,assembly[row]['matrix_blender'])
    expected={i for i,item in enumerate(assembly) if item['render_role']=='source_geometry'}
    assert seen==expected
    supplemental=set(assembly_report.get('supplemental_blueprint_instances',[]))
    supplemental_rows={i for i,item in enumerate(assembly) if item['id'] in supplemental and item['render_role']=='source_geometry'}
    assert supplemental_rows<=seen
    ground_folder=WORK/'preview-light/ground'
    ground=json.loads((ground_folder/'ground-bake-report.json').read_text('utf-8'))
    tiles={(t['x'],t['y']):t for t in ground['tiles']};seams=[]
    for (x,y),tile in tiles.items():
        first=np.array(Image.open(ground_folder/tile['png']))
        for dx,dy in ((252,0),(0,252)):
            other=tiles.get((x+dx,y+dy))
            if not other:continue
            second=np.array(Image.open(ground_folder/other['png']))
            a=first[:,-4:] if dx else first[-4:];b=second[:,:4] if dx else second[:4]
            error=int(np.max(np.abs(a.astype(int)-b.astype(int))));assert error==0,(x,y,dx,dy,error)
            seams.append(error)
    with path.open('rb') as handle:digest=hashlib.file_digest(handle,'sha256').hexdigest()
    write('glb-validation-report.json',dict(map=NAME,source_platform='PC',glb_structure_verified=True,
          all_buffer_spans_checked=True,source_meshes_geometry_uv_verified=len(seen_mesh),
          source_instances_checked=len(seen),maximum_matrix_difference=worst,embedded_images_checked=len(doc['images']),
          ground_seams_checked=len(seams),maximum_ground_seam_error=max(seams,default=0),
          blueprint_default_structure_instances_checked=len(supplemental_rows),
          source_catalogue_sha256=catalogue_fingerprints(),
          no_external_file_dependencies=True,profile=PROFILE,bytes=path.stat().st_size,sha256=digest,
          required_extensions=doc.get('extensionsRequired',[])))
    print('SKYLINE_GLB_VALIDATED',len(seen),'instances',len(seen_mesh),'source meshes',flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--glb',action='store_true')
    args=p.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [] if 'bpy' in sys.modules else None)
    if args.glb:glb()
    else:blend()
