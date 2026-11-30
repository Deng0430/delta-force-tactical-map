"""Write a self-contained, indexed, GPU-instanced low-memory Skyline GLB.

No geometry is expanded per placement. Non-TRS (sheared) source transforms use
ordinary matrix nodes, preserving those transforms rather than flattening them.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import shutil
import struct
import tempfile

import numpy as np

from pc_skyline_common import ROOT, SOURCE, WORK, EXPORT, NAME, PROFILE
from pc_model_material_bindings import effective_material_paths

MODEL_STEM='skyline-pc-textured'
TERRAIN_STEP=2


def trs(matrix):
    m=np.asarray(matrix,np.float64);a=m[:3,:3];scale=np.linalg.norm(a,axis=0)
    if np.min(scale)<1e-9:return None
    r=a/scale
    if np.linalg.det(r)<0:scale[0]*=-1;r[:,0]*=-1
    if np.max(np.abs(r.T@r-np.eye(3)))>2e-6:return None
    q=np.array([np.copysign(np.sqrt(max(0,1+r[0,0]-r[1,1]-r[2,2]))/2,r[2,1]-r[1,2]),
                np.copysign(np.sqrt(max(0,1-r[0,0]+r[1,1]-r[2,2]))/2,r[0,2]-r[2,0]),
                np.copysign(np.sqrt(max(0,1-r[0,0]-r[1,1]+r[2,2]))/2,r[1,0]-r[0,1]),
                np.sqrt(max(0,1+np.trace(r)))/2])
    q/=np.linalg.norm(q);x,y,z,w=q
    rebuilt=np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],
                      [2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],
                      [2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]])*scale
    if np.max(np.abs(rebuilt-a))>2e-6:return None
    return m[:3,3],q,scale


def main(rebuild=False):
    EXPORT.mkdir(parents=True,exist_ok=True);target=EXPORT/(MODEL_STEM+'.glb')
    if target.exists() and not rebuild:raise FileExistsError('Explicit --rebuild required')
    lib={m['id']:m for m in json.loads((SOURCE/'mesh-manifest.json').read_text('utf-8'))['meshes']}
    assembly=json.loads((SOURCE/'assembly-manifest.json').read_text('utf-8'))
    definitions=json.loads((WORK/'mesh-material-slots.json').read_text('utf-8'))
    sections=json.loads((WORK/'mesh-sections.json').read_text('utf-8'))['meshes']
    portable=json.loads((WORK/'preview-light/portable-materials.json').read_text('utf-8'))
    recipes=portable['materials'];overrides={(o['package'],o['component']):o['materials'] for o in definitions['overrides']}
    batches=collections.defaultdict(list)
    for row,item in enumerate(assembly['instances']):
        if item['render_role']!='source_geometry':continue
        item['_assembly_row']=row
        slots=effective_material_paths(item,definitions,overrides)
        batches[item['mesh_id'],slots].append(item)
    doc=dict(asset=dict(version='2.0',generator='PC Skyline validated-source lightweight export'),
             scene=0,scenes=[dict(nodes=[0])],nodes=[dict(name=NAME,children=[],
             matrix=[1,0,0,0,0,0,-1,0,0,1,0,0,0,0,0,1])],meshes=[],materials=[],
             textures=[],images=[],samplers=[dict(magFilter=9729,minFilter=9987,wrapS=10497,wrapT=10497)],
             accessors=[],bufferViews=[],buffers=[],extensionsUsed=['KHR_mesh_quantization','EXT_mesh_gpu_instancing','KHR_texture_transform'],
             extensionsRequired=['KHR_mesh_quantization','EXT_mesh_gpu_instancing'])
    mats={};images={};geometries={};gpu_count=matrix_count=0
    with tempfile.TemporaryDirectory(prefix='skyline-glb-',dir=ROOT) as scratch:
        binary_path=Path(scratch)/'geometry.bin'
        with binary_path.open('wb') as blob:
            def view(contents,target_type=None):
                while blob.tell()%4:blob.write(b'\0')
                at=blob.tell();blob.write(contents)
                value=dict(buffer=0,byteOffset=at,byteLength=len(contents))
                if target_type:value['target']=target_type
                doc['bufferViews'].append(value);return len(doc['bufferViews'])-1
            def accessor(array,kind,component=5126,normal=False,bounds=False):
                array=np.ascontiguousarray(array)
                if component==5120 and kind=='VEC3':
                    padded=np.zeros((len(array),4),'i1');padded[:,:3]=array
                    v=view(padded.tobytes(),34962);doc['bufferViews'][v]['byteStride']=4
                else:v=view(array.tobytes(),34963 if kind=='SCALAR' else 34962)
                item=dict(bufferView=v,componentType=component,count=len(array),type=kind)
                if normal:item['normalized']=True
                if bounds:item.update(min=array.min(axis=0).astype(float).tolist(),max=array.max(axis=0).astype(float).tolist())
                doc['accessors'].append(item);return len(doc['accessors'])-1
            def image(path):
                contents=path.read_bytes();digest=hashlib.sha256(contents).hexdigest()
                if digest in images:return images[digest]
                doc['images'].append(dict(bufferView=view(contents),mimeType='image/jpeg' if path.suffix.lower() in ('.jpg','.jpeg') else 'image/png',
                                          name=path.name,extras=dict(sha256=digest)))
                doc['textures'].append(dict(sampler=0,source=len(doc['images'])-1))
                images[digest]=len(doc['textures'])-1;return images[digest]
            def material(path):
                if path in mats:return mats[path]
                recipe=recipes.get(path);pbr=dict(metallicFactor=0,roughnessFactor=.85)
                value=dict(name=path.rsplit('/',1)[-1],pbrMetallicRoughness=pbr,doubleSided=True)
                if recipe:
                    pbr['baseColorFactor']=[1,1,1,1] if recipe['color_png'] else recipe['constant_color']
                    sx,sy,ox,oy=recipe['uv_scale_offset']
                    for normal,field in ((False,'color_png'),(True,'normal_png')):
                        if not recipe[field]:continue
                        info=dict(index=image(WORK/recipe[field]))
                        if [sx,sy,ox,oy]!=[1,1,0,0]:info['extensions']={'KHR_texture_transform':dict(scale=[sx,sy],offset=[ox,oy])}
                        if normal:value['normalTexture']=info
                        else:pbr['baseColorTexture']=info
                    if recipe['blend_mode']=='BLEND_Masked':value.update(alphaMode='MASK',alphaCutoff=.5)
                    value['extras']=dict(source_material=path,complete_original_shader=False)
                else:pbr['baseColorFactor']=[.55,.55,.55,1]
                doc['materials'].append(value);mats[path]=len(doc['materials'])-1;return mats[path]
            for number,((ident,slots),items) in enumerate(batches.items(),1):
                if ident not in geometries:
                    geometry=np.load(SOURCE/lib[ident]['geometry'],allow_pickle=False)
                    vertices=geometry['vertices'];faces=geometry['faces'];uv=geometry['uvs'];normals=geometry['normals']
                    attributes=dict(POSITION=accessor(vertices.astype('<f4'),'VEC3',bounds=True),
                                    TEXCOORD_0=accessor(uv.astype('<f4'),'VEC2'))
                    if len(normals):attributes['NORMAL']=accessor(np.clip(np.rint(normals*127),-127,127).astype('i1'),'VEC3',5120,True)
                    primitives=[]
                    for section in sections[ident]['sections']:
                        if not section['triangles']:continue
                        triangles=faces[section['first_triangle']:section['first_triangle']+section['triangles']]
                        keys=np.sort(triangles,axis=1);valid=np.all(keys[:,1:]!=keys[:,:-1],axis=1)
                        triangles=triangles[valid]
                        _,first=np.unique(np.sort(triangles,axis=1),axis=0,return_index=True);triangles=triangles[np.sort(first)]
                        dtype='<u2' if len(vertices)<=65535 else '<u4';component=5123 if dtype=='<u2' else 5125
                        primitives.append(dict(attributes=attributes,indices=accessor(triangles.astype(dtype).ravel(),'SCALAR',component),slot=section['slot']))
                    geometries[ident]=primitives
                primitives=[]
                for original in geometries[ident]:
                    item={k:v for k,v in original.items() if k!='slot'};item['material']=material(slots[original['slot']]);primitives.append(item)
                doc['meshes'].append(dict(name=lib[ident]['asset'].rsplit('/',1)[-1],primitives=primitives,
                                         extras=dict(source_mesh_id=ident,selected_original_source_lod=True)))
                mesh_index=len(doc['meshes'])-1
                decomposed=[];gpu_rows=[]
                for item in items:
                    result=trs(item['matrix_blender'])
                    if result is not None:decomposed.append(result);gpu_rows.append(item['_assembly_row'])
                    else:
                        doc['nodes'].append(dict(mesh=mesh_index,matrix=np.asarray(item['matrix_blender']).T.ravel().tolist(),
                                                 extras=dict(source_assembly_row=item['_assembly_row'])))
                        doc['nodes'][0]['children'].append(len(doc['nodes'])-1);matrix_count+=1
                if decomposed:
                    t,q,s=[np.asarray(v,'<f4') for v in zip(*decomposed)]
                    attrs=dict(TRANSLATION=accessor(t,'VEC3'),ROTATION=accessor(q,'VEC4'),SCALE=accessor(s,'VEC3'))
                    doc['nodes'].append(dict(mesh=mesh_index,extensions={'EXT_mesh_gpu_instancing':dict(attributes=attrs)},
                                             extras=dict(original_instance_count=len(decomposed),source_assembly_rows=gpu_rows)))
                    doc['nodes'][0]['children'].append(len(doc['nodes'])-1);gpu_count+=len(decomposed)
                if number%500==0:print('SKYLINE_GLB_BATCHES',number,'/',len(batches),flush=True)
            field=np.load(SOURCE/'terrain-heightfield.npz',allow_pickle=False)
            height=field['height_m'];xs=field['x_m'];ys=field['y_ue_m']
            ground_folder=WORK/'preview-light/ground';ground=json.loads((ground_folder/'ground-bake-report.json').read_text('utf-8'))
            dy,dx=np.gradient(height[::TERRAIN_STEP,::TERRAIN_STEP],TERRAIN_STEP);normal=np.stack((-dx,dy,np.ones_like(dx)),axis=-1)
            normal/=np.linalg.norm(normal,axis=-1,keepdims=True)
            for tile in ground['tiles']:
                col,row=tile['x'],tile['y'];tw,th=tile['metres_xy']
                yy=np.arange(row,row+th+1,TERRAIN_STEP);xx=np.arange(col,col+tw+1,TERRAIN_STEP);X,Y=np.meshgrid(xx,yy)
                vertices=np.c_[xs[X].ravel(),-ys[Y].ravel(),height[Y,X].ravel()].astype('<f4')
                ids=np.arange(X.size,dtype=np.uint32).reshape(X.shape);a=ids[:-1,:-1].ravel();b=ids[:-1,1:].ravel();c=ids[1:,:-1].ravel();d=ids[1:,1:].ravel()
                faces=np.r_[np.c_[a,c,b],np.c_[b,c,d]].astype('<u2')
                length=tile['resolution']+2*tile['gutter']
                uv=np.c_[((X.ravel()-col)/tw*tile['resolution']+tile['gutter'])/length,
                         ((Y.ravel()-row)/th*tile['resolution']+tile['gutter'])/length].astype('<f4')
                attrs=dict(POSITION=accessor(vertices,'VEC3',bounds=True),TEXCOORD_0=accessor(uv,'VEC2'),
                           NORMAL=accessor(np.rint(normal[Y//TERRAIN_STEP,X//TERRAIN_STEP].reshape(-1,3)*127).astype('i1'),'VEC3',5120,True))
                doc['materials'].append(dict(name=f'Ground_{col}_{row}',pbrMetallicRoughness=dict(metallicFactor=0,roughnessFactor=.95,
                    baseColorTexture=dict(index=image(ground_folder/tile['png'])))))
                primitive=dict(attributes=attrs,indices=accessor(faces.ravel(),'SCALAR',5123),material=len(doc['materials'])-1)
                doc['meshes'].append(dict(name=f'Terrain_{col}_{row}',primitives=[primitive]))
                doc['nodes'].append(dict(mesh=len(doc['meshes'])-1,matrix=field['matrix_blender'].T.ravel().tolist()))
                doc['nodes'][0]['children'].append(len(doc['nodes'])-1)
            while blob.tell()%4:blob.write(b'\0')
            binary_size=blob.tell()
        doc['buffers']=[dict(byteLength=binary_size)]
        encoded=json.dumps(doc,ensure_ascii=False,separators=(',',':')).encode('utf-8')
        encoded+=b' '*((-len(encoded))%4)
        with target.open('wb') as handle:
            handle.write(struct.pack('<III',0x46546c67,2,12+8+len(encoded)+8+binary_size))
            handle.write(struct.pack('<II',len(encoded),0x4e4f534a));handle.write(encoded)
            handle.write(struct.pack('<II',binary_size,0x004e4942))
            with binary_path.open('rb') as source:shutil.copyfileobj(source,handle,1024*1024)
    with target.open('rb') as handle:digest=hashlib.file_digest(handle,'sha256').hexdigest()
    report=dict(map=NAME,profile=PROFILE,glb=target.name,bytes=target.stat().st_size,sha256=digest,
                source_visible_instances=gpu_count+matrix_count,gpu_instanced_placements=gpu_count,
                exact_matrix_nodes=matrix_count,terrain_tiles=len(ground['tiles']),unique_mesh_buffers=len(geometries),
                terrain_preview_spacing_m=TERRAIN_STEP,terrain_source_spacing_m=1,
                embedded_images=len(images),all_images_embedded=True,source_lod_geometry=True,
                normals_quantized_bits=8,positions_float32=True,temporary_binary_removed=True,
                required_extensions=doc['extensionsRequired'])
    (EXPORT/'glb-build-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print('SKYLINE_GLB_DONE',json.dumps(report,ensure_ascii=False),flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--rebuild',action='store_true')
    main(p.parse_args().rebuild)
