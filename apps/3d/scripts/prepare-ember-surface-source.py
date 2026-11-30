"""Prepare read-only recovered mobile Cracked geometry for height sampling.

Preserves the separate 3D workspace. Validate raw vertex/index bytes and packed
normals, correcting the old derived face winding only in this new source pack.
No material inference, bounding-box roofs or HLOD shells enter the height data.
"""
from pathlib import Path as _WorkspacePath
import sys as _workspace_sys
_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))
from workspace_paths import APP_2D, APP_3D, CURATED, resource_path
import collections
import hashlib
import json
from pathlib import Path
import shutil
import struct
import sys
import tempfile

sys.dont_write_bytecode=True
sys.stdout.reconfigure(encoding='utf-8')
import numpy as np

ROOT=Path(__file__).resolve().parents[1]
PROJECT=Path(str(APP_3D))
RESOURCES=PROJECT/'resources'
ARCHITECTURE=RESOURCES/'exports-cracked-detailed-v2'
ROCKS=RESOURCES/'exports-cracked-source-materials/rocks'
TERRAIN=RESOURCES/'cracked-source-data'
RAW=RESOURCES/'backup-20261109111225/plain-chunk82'
OUT=ROOT/'source/手游提取资源/烬区/高度数据'
sys.path.insert(0,str(PROJECT/'scripts'))
from prepare_pc_trench import extra_vertex_data
from inspect_cracked_detail import component_matrix
from probe_static_mesh_buffers import read_buffer


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_json(path):
    return json.loads(path.read_text('utf-8'))


def main():
    destination=OUT/'source-data'
    if destination.exists():
        raise FileExistsError('Prepared geometry is immutable; choose another source pack version')
    OUT.mkdir(parents=True,exist_ok=True)
    architecture=read_json(ARCHITECTURE/'assembly-manifest.json')
    rocks=read_json(ROCKS/'rock-assembly-manifest.json')
    library=read_json(ARCHITECTURE/'mesh-manifest.json')
    if architecture['failures'] or architecture['missing_buffers']:
        raise ValueError('Incomplete recovered architecture')
    by_mesh={mesh['id']:mesh for mesh in library['meshes']}
    input_instances=architecture['instances']+rocks['instances']
    mesh_ids=sorted({item['mesh_id'] for item in input_instances})
    if len(input_instances)!=3746 or len(mesh_ids)!=230:
        raise ValueError('Unexpected retained model inventory; audit changed source coverage first')
    protected={str(path):digest(path) for path in (
        ARCHITECTURE/'assembly-manifest.json',ARCHITECTURE/'mesh-manifest.json',
        ROCKS/'rock-assembly-manifest.json',ROCKS/'rock-surface-audit.json',
        TERRAIN/'terrain-heightfield.npz',TERRAIN/'terrain-recovery-report.json')}
    terrain_report=read_json(TERRAIN/'terrain-recovery-report.json')
    if not terrain_report['complete_sample_coverage'] or terrain_report['invented_heights']:
        raise ValueError('Missing/invented source terrain')
    packages=read_json(RAW/'package-metadata.json')['packages']
    landscape=next(p for p in packages if p['record']==terrain_report['source_component_record'])
    index=next(i for i,e in enumerate(landscape['exports'],1) if e['class']=='/Script/Landscape.CDLODComponent')
    convert=np.diag([.01,-.01,.01,1])
    terrain_matrix=convert@component_matrix(landscape,index)@np.diag([1,-1,1,1])
    if not np.array_equal(terrain_matrix,np.eye(4)):
        raise ValueError('Source landscape transform requires explicit registration')
    del packages
    with tempfile.TemporaryDirectory(dir=OUT,prefix='.prepare-ember-') as temporary:
        stage=Path(temporary)/'source-data'
        (stage/'meshes').mkdir(parents=True)
        prepared=[]
        for key in mesh_ids:
            mesh=by_mesh[key]
            raw_path=RAW/mesh['source']
            data=raw_path.read_bytes()
            info=read_buffer(data,mesh['buffer_offset'],allow_extended_layout=True)
            if any(info[name]!=mesh[name] for name in ('vertex_offset','vertex_count','index_offset','triangle_count','index_stride')):
                raise ValueError('Recovered source buffer layout changed: '+key)
            original=np.frombuffer(data,'<f4',mesh['vertex_count']*3,mesh['vertex_offset']).reshape(-1,3).copy()
            faces=np.frombuffer(data,'<u4' if mesh['index_stride']==4 else '<u2',
                                mesh['triangle_count']*3,mesh['index_offset']).reshape(-1,3).astype(np.uint32)
            if hashlib.sha256(original.tobytes()+faces.tobytes()).hexdigest()!=mesh['geometry_sha256']:
                raise ValueError('Original source vertex/index hash mismatch: '+key)
            vertices=original*np.asarray([.01,-.01,.01],np.float32)
            with np.load(ARCHITECTURE/mesh['geometry'],allow_pickle=False) as previous:
                if not np.array_equal(previous['vertices'],vertices) or not np.array_equal(previous['faces'],faces[:,[0,2,1]]):
                    raise ValueError('Retained 3D geometry differs from source: '+key)
            _,normals=extra_vertex_data(data,mesh)
            if len(normals)!=len(vertices):
                raise ValueError('Missing independent source normals: '+key)
            cross=np.cross(vertices[faces[:,1]]-vertices[faces[:,0]],vertices[faces[:,2]]-vertices[faces[:,0]])
            lengths=np.linalg.norm(cross,axis=1)
            dot=np.einsum('ij,ij->i',cross,normals[faces].mean(axis=1))
            valid=lengths>1e-8
            agreement=float(np.mean(dot[valid]>0))
            weighted=float(lengths[valid&(dot>0)].sum()/lengths[valid].sum())
            if agreement<.90 or weighted<.95:
                raise ValueError(f'Unverified outward source winding: {key}: {agreement}, {weighted}')
            file=stage/'meshes'/f'{key}.npz'
            np.savez_compressed(file,vertices=vertices,faces=faces.astype(np.int32),normals=normals)
            prepared.append(dict(id=key,geometry=file.relative_to(stage).as_posix(),
                                 geometry_file_sha256=digest(file),raw_source_record=mesh['source'],raw_source_sha256=hashlib.sha256(data).hexdigest(),
                                 raw_geometry_sha256=mesh['geometry_sha256'],vertices=len(vertices),triangles=len(faces),
                                 winding='Raw UE indices after reflecting Y; reverses the older derived 3D copy only',
                                 source_vertex_normal_agreement=agreement,area_weighted_normal_agreement=weighted,
                                 bounds_min_m=vertices.min(axis=0).tolist(),bounds_max_m=vertices.max(axis=0).tolist()))
        instances=[]
        seen=set()
        for item in input_instances:
            mesh=by_mesh[item['mesh_id']]
            matrix=np.asarray(item['matrix_blender'],np.float64)
            identity=(item['mesh_id'],tuple(np.round(matrix.ravel(),5)))
            if identity in seen:
                continue
            seen.add(identity)
            lo,hi=mesh['bounds_min_m'],mesh['bounds_max_m']
            corners=np.asarray([[x,y,z] for x in (lo[0],hi[0]) for y in (lo[1],hi[1]) for z in (lo[2],hi[2])])
            world=corners@matrix[:3,:3].T+matrix[:3,3]
            bounds=np.stack((world.min(axis=0),world.max(axis=0)))
            if not np.allclose(bounds,np.asarray(item['world_bounds']),rtol=0,atol=.0002):
                raise ValueError('Source placement bounds changed: '+item['id'])
            instances.append(dict(item,render_role='source_geometry',scene_group=item.get('sublevel','source_rocks'),
                                  world_bounds=bounds.tolist()))
        with np.load(TERRAIN/'terrain-heightfield.npz',allow_pickle=False) as source:
            np.savez_compressed(stage/'terrain-heightfield.npz',**{key:source[key] for key in source.files},matrix_blender=terrain_matrix)
        assembly=dict(source_platform='mobile',map='ember',world='Cracked',instances=instances,failures=[],complete_game_level=False,
                      source_instances=len(input_instances),source_buildings=architecture['counts']['named_building']+architecture['counts']['merged_building'],
                      source_rock_instances=len(rocks['instances']),name_mapping_method=architecture['name_mapping_method'],
                      source_geometry_parity={'pc':'user-confirmed','mobile':'source'},
                      scope='Retained source near architecture, separate intact warehouse, and fine rocks; no HLOD shells or destroyed variants')
        mesh_report=dict(source_platform='mobile',meshes=prepared,failures=[],
                         recovered_meshes=len(prepared),triangles=sum(m['triangles'] for m in prepared),
                         min_source_normal_agreement=min(m['source_vertex_normal_agreement'] for m in prepared))
        audit=dict(source_platform='mobile',source_backup='backup-20261109111225',protected_inputs_sha256=protected,
                   instances=len(instances),buildings=assembly['source_buildings'],rocks=len(rocks['instances']),
                   original_3d_inputs_unchanged=True,source_normal_winding_verified=True,
                   terrain_component_record=terrain_report['source_component_record'],terrain_component_export=index,
                   terrain_matrix_blender=terrain_matrix.tolist(),terrain_samples_invented=False,
                   known_rock_surface_caveat=read_json(ROCKS/'rock-surface-audit.json')['near_median_over_2m'],
                   scene_counts=dict(collections.Counter(item['scene_group'] for item in instances)))
        for name,value in [('assembly-manifest.json',assembly),('mesh-manifest.json',mesh_report),('source-audit.json',audit)]:
            (stage/name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n','utf-8')
        for path,expected in protected.items():
            if digest(Path(path))!=expected:
                raise ValueError('Read-only source changed: '+path)
        # Directory renames are denied by this source volume's Windows setup.
        # copytree still refuses an existing destination; verify every output.
        shutil.copytree(stage,destination)
        for file in stage.rglob('*'):
            if file.is_file() and digest(file)!=digest(destination/file.relative_to(stage)):
                raise ValueError('Prepared source copy checksum mismatch')
    print(json.dumps({'source':str(destination),'instances':len(instances),'unique_meshes':len(prepared),
                      'buildings':assembly['source_buildings'],'rocks':len(rocks['instances']),
                      'min_source_normal_agreement':mesh_report['min_source_normal_agreement']},ensure_ascii=False),flush=True)


if __name__=='__main__':
    main()
