"""Restore only validated highest Skyline buffers into an isolated height source.

No game files, existing light catalogues or delivered models are changed.
Raw highest buffers and decoded NPZs remain until independent height QA ends.
"""
import hashlib
import json
from pathlib import Path
import shutil
import sys

import numpy as np

sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parent))
from project_paths import RESOURCES
from recover_pc_blueprint_structures import SourceAssets
from prepare_pc_trench import extra_vertex_data

BASE=RESOURCES/'pc-1.101.37119.18/maps/skyline'
DEST=BASE/'height-source-data'


def digest(path):
    with path.open('rb') as handle:return hashlib.file_digest(handle,'sha256').hexdigest()


def checked_copy(source,target):
    if target.exists():
        if digest(source)!=digest(target):raise ValueError('Refusing to change an existing height source: '+str(target))
        return
    target.parent.mkdir(parents=True,exist_ok=True)
    shutil.copy2(source,target)


def main():
    source_catalogue=BASE/'source-data/mesh-manifest-highest-source.json'
    library=json.loads(source_catalogue.read_text('utf-8'))
    if library.get('failures'):raise ValueError('Highest source catalogue has unresolved failures')
    if library.get('light_source_lods_selected'):raise ValueError('Never use the light catalogue as highest height source')
    original=json.loads((BASE/'extraction-manifest.json').read_text('utf-8'))
    by_file={entry['file']:entry for entry in original.values()}
    chosen={mesh['buffer']['file']:mesh['buffer'] for mesh in library['meshes']}
    for mesh in library['meshes']:
        high=max(mesh['all_validated_lods'],key=lambda b:(b['vertex_count'],b['triangle_count']))
        if mesh['buffer']!=high:raise ValueError('Catalogue selected a non-highest source LOD: '+mesh['asset'])
    expected_bytes=sum(by_file[file]['bytes'] for file in chosen)
    DEST.mkdir(parents=True,exist_ok=True)
    if shutil.disk_usage(DEST).free<expected_bytes+600*1024**2+1024**3:
        raise ValueError('Insufficient disk for bounded highest buffers, NPZs and working headroom')
    assets=SourceAssets(DEST,4*1024**3)
    wanted=[buffer['path'] for buffer in chosen.values()]
    assets.lookup(wanted=wanted)
    entries=[]
    for file,buffer in chosen.items():
        if by_file[file]['sha256']!=buffer['sha256']:raise ValueError('Retained highest buffer/source hash mismatch')
        entry=assets.entries.get(buffer['path'].casefold())
        if not entry:raise ValueError('Highest buffer absent from current verified indexes: '+buffer['path'])
        if entry['unpacked_bytes']!=by_file[file]['bytes']:raise ValueError('Highest buffer byte length changed')
        entries.append(entry)
    print('SKYLINE_HEIGHT_SOURCE_PLAN',len(library['meshes']),'meshes',len(entries),'exact buffers',expected_bytes,'raw bytes',flush=True)
    assets.extract_entries(entries,'Skyline highest validated height buffers only')
    geometry=DEST/'meshes';geometry.mkdir(exist_ok=True)
    results=[];total_vertices=total_triangles=0
    for number,mesh in enumerate(library['meshes'],1):
        buffer=mesh['buffer'];entry=assets.manifest[buffer['path'].casefold()]
        if entry['file']!=buffer['file']:raise ValueError('Isolated highest buffer relative path changed')
        path=DEST/entry['file']
        if digest(path)!=buffer['sha256']:raise ValueError('Restored highest buffer differs from retained source')
        data=path.read_bytes();n=buffer['vertex_count'];nf=buffer['triangle_count']
        vertices=np.frombuffer(data,'<f4',n*3,buffer['vertex_offset']).reshape(-1,3).copy()
        vertices*=np.array([.01,-.01,.01],np.float32)
        faces=np.frombuffer(data,'<u4' if buffer['index_stride']==4 else '<u2',nf*3,
                            buffer['index_offset']).reshape(-1,3).astype(np.int32)
        uvs,normals=extra_vertex_data(data,buffer)
        if not np.isfinite(vertices).all() or faces.min()<0 or faces.max()>=n:
            raise ValueError('Invalid decoded highest geometry: '+mesh['asset'])
        if uvs.shape!=(n,2) or normals.shape not in ((n,3),(0,3)):
            raise ValueError('Unexpected highest UV/normal layout')
        arrays=dict(vertices=vertices,faces=faces,uvs=uvs,normals=normals)
        target=DEST/mesh['geometry']
        if target.parent!=geometry:raise ValueError('Highest geometry path escaped isolated mesh directory')
        if target.exists():
            with np.load(target,allow_pickle=False) as prior:
                if not all(np.array_equal(prior[key],value) for key,value in arrays.items()):
                    raise ValueError('Refusing to overwrite changed highest NPZ: '+str(target))
        else:np.savez_compressed(target,**arrays)
        results.append(dict(id=mesh['id'],geometry=mesh['geometry'],bytes=target.stat().st_size,sha256=digest(target)))
        total_vertices+=n;total_triangles+=nf
        if number%400==0:print('SKYLINE_HIGHEST_NPZ',number,'/',len(library['meshes']),flush=True)
    if total_vertices!=library['vertices'] or total_triangles!=library['triangles']:
        raise ValueError('Highest source total geometry counts disagree')
    # Exact catalogue/assembly bytes preserve their independently retained
    # evidence. The original header references remain provenance only; height
    # sampling consumes the verified highest render buffers and NPZ geometry.
    checked_copy(source_catalogue,DEST/'mesh-manifest.json')
    checked_copy(BASE/'source-data/assembly-manifest.json',DEST/'assembly-manifest.json')
    for name in ('terrain-heightfield.npz','terrain-recovery-report.json','terrain-native-hole-data.npz'):
        source=BASE/'source-data'/name
        if source.exists():checked_copy(source,DEST/name)
    report=dict(status='complete',source_platform='PC',source_art_world='Skyline',
        gameplay_reference='Dday Map616 references Skyline; registration and valid bounds audited separately',
        original_light_catalogues_and_models_modified=False,highest_only=True,
        meshes=len(results),vertices=total_vertices,triangles=total_triangles,
        original_highest_manifest_sha256=digest(source_catalogue),
        source_hashes={name:digest(DEST/name) for name in ('mesh-manifest.json','assembly-manifest.json','terrain-heightfield.npz')},
        raw_buffers=len(chosen),raw_bytes=expected_bytes,npz_bytes=sum(row['bytes'] for row in results),
        geometry_files=results,raw_and_highest_npz_retained_for_independent_qa=True,
        missing_source_terrain_not_fabricated=True)
    (DEST/'highest-source-recovery-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print('SKYLINE_HEIGHT_HIGHEST_READY',json.dumps({key:value for key,value in report.items() if key!='geometry_files'},ensure_ascii=False),flush=True)


if __name__=='__main__':main()
