"""Extract the named PC Skyline base scene, without unpacking the whole game."""
import argparse
import collections
import json
import hashlib
from pathlib import Path

from pc_skyline_common import ROOT, SOURCE, NAME, WORLD, PREFIX, GROUPS, configure


def scenes(extract):
    assets = extract.Assets()
    assets.lookup(prefix=PREFIX)
    chosen = []
    for entry in assets.entries.values():
        path = entry['path']
        parts = path[len(PREFIX):].split('/')
        group = parts[1] if len(parts) > 1 and parts[0] == 'Runtime' else None
        if ((group in GROUPS and Path(path).suffix in ('.umap', '.uexp')) or
            (group == 'LandscapeCDLOD' and
             (('/Asset/' in path and Path(path).suffix in ('.uasset', '.uexp')) or
              path.endswith(('/LandscapeCDLOD.umap', '/LandscapeCDLOD.uexp'))))):
            chosen.append(entry)
    assets.extract_entries(chosen, 'PC Skyline scene / source heightfield')
    packages = []
    for entry in chosen:
        if not entry['path'].endswith('.umap'):
            continue
        header = assets.extract(entry)
        body = assets.entries[(entry['path'][:-5] + '.uexp').casefold()]
        packages.append(extract.decode_scene(header, assets.extract(body), entry['path']))
    extract.write_json(ROOT / 'scene-packages.json',
                       dict(source_platform='PC', map=NAME, world=WORLD,
                            packages=packages, scene_groups=sorted(GROUPS),
                            scope='Base static visual scene; no physics proxies, HLOD duplicates or event-state overlays'))
    refs = collections.Counter(t['value'].split('.')[0]
                               for p in packages for e in p['exports']
                               for t in e.get('properties', [])
                               if t['name'] == 'StaticMesh' and str(t.get('value', '')).startswith('/Game/'))
    extract.write_json(ROOT / 'mesh-references.json', dict(refs))
    errors = [dict(package=p['asset_path'], **f) for p in packages for f in p['property_failures']]
    extract.write_json(ROOT / 'scene-extraction-summary.json',
                       dict(map=NAME, packages=len(packages), mesh_references=len(refs),
                            property_failures=errors, unique_mesh_components=sum(refs.values()),
                            groups=dict(collections.Counter(p['asset_path'].split('/Runtime/')[1].split('/')[0]
                                                            for p in packages))))
    print('SKYLINE_SCENES_DONE', len(packages), 'packages', len(refs),
          'meshes', len(errors), 'property errors', flush=True)
    if errors:
        print('SCENE_ERROR_EXAMPLES', errors[:8], flush=True)


def meshes(extract):
    refs = json.loads((ROOT / 'mesh-references.json').read_text('utf-8'))
    assets = extract.Assets()
    entries = assets.package_files(refs)
    existing = {e['path'].casefold() for e in entries}
    missing = [r for r in refs if (extract.source_path(r)+'.uasset').casefold() not in existing]
    extract.write_json(ROOT / 'mesh-extraction-plan.json',
                       dict(unique_mesh_references=len(refs), files=len(entries),
                            bytes=sum(e['unpacked_bytes'] for e in entries),
                            missing_package_headers=missing))
    assets.extract_entries(entries, 'PC Skyline referenced render meshes')
    if missing:
        raise ValueError('Missing named meshes: ' + str(missing[:8]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage', choices=('scenes', 'meshes', 'geometry', 'placements', 'terrain', 'light-geometry'), required=True)
    args = parser.parse_args()
    ROOT.mkdir(parents=True, exist_ok=True)
    extract, prepare, _, _ = configure()
    if args.stage == 'scenes':
        scenes(extract)
    elif args.stage == 'meshes':
        meshes(extract)
    elif args.stage == 'geometry':
        prepare.meshes()
    elif args.stage == 'placements':
        prepare.placements()
        # A zero-scaled source actor has no renderable surface. Do not invent
        # a replacement transform just to make the scene appear complete.
        import numpy as np
        from inspect_cracked_detail import component_matrix
        path=SOURCE/'assembly-manifest.json'
        assembly=json.loads(path.read_text('utf-8'))
        packages={p['asset_path']:p for p in json.loads((ROOT/'scene-packages.json').read_text('utf-8'))['packages']}
        remaining=[];zero=[]
        for failure in assembly['failures']:
            if failure['error']=='Singular/nonfinite source transform':
                matrix=component_matrix(packages[failure['package']],failure['component'])
                if np.isfinite(matrix).all() and abs(np.linalg.det(matrix[:3,:3])) < 1e-12:
                    zero.append(dict(**failure,reason='Serialized zero-scale source component; not renderable'))
                    continue
            remaining.append(failure)
        assembly['failures']=remaining
        assembly['nonrenderable_zero_scale_source_components']=zero
        extract.write_json(path,assembly)
        if remaining:raise ValueError('Unresolved Skyline placement failures: '+str(remaining[:3]))
    elif args.stage == 'terrain':
        from recover_map_terrain import recover
        report=recover(ROOT,preserve_bound_disagreements=True,named_pc=True)
        print('SKYLINE_TERRAIN',report['grid_shape'],'shared-edge error',report['max_shared_edge_height_difference_m'],
              'preserved source-bound warnings',len(report['nonhole_stored_bound_disagreements']),flush=True)
    elif args.stage == 'light-geometry':
        light_geometry(extract,prepare)


def light_geometry(extract,prepare):
    import numpy as np
    path=SOURCE/'mesh-manifest.json'
    report=json.loads(path.read_text('utf-8'))
    if report.get('light_source_lods_selected'):
        print('SOURCE_LODS_ALREADY_SELECTED',flush=True);return
    extract.write_json(SOURCE/'mesh-manifest-highest-source.json',report)
    folder=SOURCE/'meshes-light';folder.mkdir(exist_ok=True)
    for i,mesh in enumerate(report['meshes'],1):
        architecture=any(s in mesh['asset'].lower() for s in ('/structures/','building','bridge'))
        ratio=.5 if architecture else .25
        candidates=mesh['all_validated_lods'];largest=max(b['vertex_count'] for b in candidates)
        within=[b for b in candidates if b['vertex_count']<=largest*ratio]
        chosen=max(within,key=lambda b:(b['vertex_count'],b['triangle_count'])) if within else min(candidates,key=lambda b:b['vertex_count'])
        data=(ROOT/chosen['file']).read_bytes()
        if hashlib.sha256(data).hexdigest()!=chosen['sha256']:raise ValueError('Source render buffer changed')
        vertices=np.frombuffer(data,'<f4',chosen['vertex_count']*3,chosen['vertex_offset']).reshape(-1,3).copy()
        vertices*=np.array([.01,-.01,.01],np.float32)
        faces=np.frombuffer(data,'<u4' if chosen['index_stride']==4 else '<u2',chosen['triangle_count']*3,
                            chosen['index_offset']).reshape(-1,3).astype(np.int32)
        uvs,normals=prepare.extra_vertex_data(data,chosen)
        target=folder/(mesh['id']+'.npz')
        np.savez_compressed(target,vertices=vertices,faces=faces,uvs=uvs,normals=normals)
        mesh.update(geometry=target.relative_to(SOURCE).as_posix(),buffer=chosen,
                    highest_source_vertex_count=largest,source_lod_vertex_budget_ratio=ratio,
                    bounds_min_m=vertices.min(axis=0).astype(float).tolist(),
                    bounds_max_m=vertices.max(axis=0).astype(float).tolist(),
                    lod_selection='Existing validated original PC LOD; no synthetic decimation',
                    normals_decoded=bool(len(normals)))
        if i%400==0:print('SKYLINE_SOURCE_LODS',i,'/',len(report['meshes']),flush=True)
    report.update(vertices=sum(m['buffer']['vertex_count'] for m in report['meshes']),
                  triangles=sum(m['buffer']['triangle_count'] for m in report['meshes']),light_source_lods_selected=True)
    extract.write_json(path,report)
    print('SKYLINE_SOURCE_LODS_DONE',report['vertices'],'vertices',report['triangles'],'triangles',flush=True)


if __name__ == '__main__':
    main()
