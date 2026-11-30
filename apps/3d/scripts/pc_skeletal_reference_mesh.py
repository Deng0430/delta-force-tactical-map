"""Read UE4 PC reference-pose geometry, not animation/game code.

Layout follows CUE4Parse FStaticLODModel.SerializeStreamedData: the serialized
FMultisizeIndexContainer ends exactly at FPositionVertexBuffer. Every index,
UV and TangentZ buffer is bounded and cross-checked; no triangle guessing.
"""
import hashlib
import json
from pathlib import Path
import struct
import sys

import numpy as np

sys.dont_write_bytecode=True
from extract_pc_vehicle_targets import ROOT
from extract_pc_trench import write_json
from probe_static_mesh_buffers import SIGNATURE
from prepare_pc_trench import extra_vertex_data


def candidates(data):
    results=[]
    for match in SIGNATURE.finditer(data):
        at=match.start()
        try:
            stride,count,element,bulk_count=struct.unpack_from('<4i',data,at)
            if stride!=element or stride!=12 or count!=bulk_count or not 3<=count<=500000:continue
            vertices=np.frombuffer(data,'<f4',count*3,at+16).reshape(-1,3)
            if not np.isfinite(vertices).all() or np.abs(vertices).max()>1e7:continue
            h=at+16+count*12
            channels,n,full,tangent,usage=struct.unpack_from('<5i',data,h+2)
            if n!=count or not 1<=channels<=8 or full not in (0,1) or tangent not in (0,1):continue
            ts,tn=struct.unpack_from('<2i',data,h+22)
            if ts!=(16 if tangent else 8) or tn!=count:continue
            uvhead=h+30+ts*count;us,un=struct.unpack_from('<2i',data,uvhead)
            if us!=(8 if full else 4) or un!=count*channels:continue
            if uvhead+8+us*un>len(data):continue
            linked=[]
            # Skeletal index container: one-byte size, bulk element size,
            # count, then count indices. It must finish exactly at this buffer.
            for size in (2,4):
                pattern=bytes([size])+struct.pack('<i',size)
                pos=data.find(pattern,0,at)
                while pos>=0:
                    icount=struct.unpack_from('<i',data,pos+5)[0]
                    if icount>0 and icount%3==0 and pos+9+icount*size==at:
                        indices=np.frombuffer(data,'<u2' if size==2 else '<u4',icount,pos+9).reshape(-1,3)
                        if indices.max()<count and len(np.unique(indices))>=count*.5:
                            linked.append((pos,size,indices))
                    pos=data.find(pattern,pos+1,at)
            if len(linked)!=1:continue
            istart,isize,indices=linked[0]
            info={'buffer_offset':at,'vertex_offset':at+16,'vertex_count':count,'triangle_count':len(indices),
                  'index_offset':istart+9,'index_stride':isize,'index_container_offset':istart,
                  'uv_channels':channels,'uv_end':uvhead+8+us*un}
            uv,normals=extra_vertex_data(data,info)
            points=vertices.copy()*[.01,-.01,.01];faces=indices.astype(np.int32)
            triangles=points[faces];cross=np.cross(triangles[:,1]-triangles[:,0],triangles[:,2]-triangles[:,0])
            lengths=np.linalg.norm(cross,axis=1);valid=lengths>1e-8
            if not valid.any() or not len(normals):continue
            agreement=np.sum(cross[valid]/lengths[valid,None]*normals[faces[valid]].mean(axis=1),axis=1)
            if np.median(agreement)<.1:continue
            info['median_source_normal_agreement']=float(np.median(agreement))
            results.append((info,points.astype(np.float32),faces,uv,normals))
        except (ValueError,struct.error,IndexError):continue
    return results


def main():
    packages=json.loads((ROOT/'decoded-packages.json').read_text('utf-8'))['packages']
    manifest=json.loads((ROOT/'extraction-manifest.json').read_text('utf-8'))
    folder=ROOT/'source-data/skeletal-reference';folder.mkdir(parents=True,exist_ok=True)
    results=[];failures=[]
    for package in packages:
        if not any(e['class']=='/Script/Engine.SkeletalMesh' for e in package['exports']):continue
        entry=manifest[package['asset'][:-7].casefold()+'.uexp'];data=(ROOT/entry['file']).read_bytes()
        if hashlib.sha256(data).hexdigest()!=entry['sha256']:raise ValueError('Source hash changed')
        choices=candidates(data)
        if not choices:
            failures.append(package['asset']);continue
        info,vertices,faces,uv,normals=max(choices,key=lambda r:(r[0]['vertex_count'],r[0]['triangle_count']))
        ident=hashlib.sha256(package['asset'].casefold().encode()).hexdigest()[:20];out=folder/(ident+'.npz')
        if out.exists():raise FileExistsError('Refusing to overwrite reference geometry')
        np.savez_compressed(out,vertices=vertices,faces=faces,uvs=uv,normals=normals)
        ref='/Game/'+package['asset'].split('/Content/',1)[1][:-7]
        results.append({'id':ident,'asset':ref,'geometry':out.relative_to(ROOT/'source-data').as_posix(),
                        'buffer':{**info,'file':entry['file'],'sha256':entry['sha256']},
                        'all_validated_lods':[row[0] for row in choices],'reference_pose_only':True,
                        'bounds_min_m':vertices.min(axis=0).tolist(),'bounds_max_m':vertices.max(axis=0).tolist()})
        print('SKELETAL_REFERENCE',Path(ref).name,info['vertex_count'],info['triangle_count'],flush=True)
    write_json(ROOT/'source-data/skeletal-reference-manifest.json',{'meshes':results,'failures':failures,'animation_and_skinning_exported':False})
    print('SKELETAL_REFERENCE_DONE',len(results),'failures',failures,flush=True)


if __name__=='__main__':main()
