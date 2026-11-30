"""Cross-check candidate mesh/path matches against placed low-detail geometry.

No directory decryption or invented transforms. Candidate names are NOT proof
until geometry at the recorded placement is checked against the existing map.
"""
import collections
import json
import math
from pathlib import Path

import numpy as np

BASE = Path(__file__).resolve().parents[1]
SOURCE = BASE / 'resources' / 'backup-20261109111225'
OLD = BASE / 'resources' / 'cracked-source-data'
OUT = BASE / 'resources' / 'exports-cracked-detailed-v1'


def ue_rotation(rotator):
    # Transpose of UE FRotationMatrix (UE multiplies row vectors).
    pitch, yaw, roll = np.radians(rotator)
    sp, cp, sy, cy, sr, cr = math.sin(pitch), math.cos(pitch), math.sin(yaw), math.cos(yaw), math.sin(roll), math.cos(roll)
    return np.array([[cp*cy, cp*sy, sp],
                     [sr*sp*cy-cr*sy, sr*sp*sy+cr*cy, -sr*cp],
                     [-(cr*sp*cy+sr*sy), cy*sr-cr*sp*sy, cr*cp]]).T


def component_matrix(package, index, visited=()):
    if index in visited or index < 1 or index > len(package['exports']):
        raise ValueError('Invalid/cyclic component parent')
    export = package['exports'][index-1]
    props = {p['name']: p for p in export.get('properties', [])}
    for name in ('bAbsoluteLocation', 'bAbsoluteRotation', 'bAbsoluteScale'):
        if props.get(name, {}).get('value'):
            raise ValueError('Absolute component transforms are not supported')
    location = props.get('RelativeLocation', {}).get('value', [0, 0, 0])
    rotation = props.get('RelativeRotation', {}).get('value', [0, 0, 0])
    scale = props.get('RelativeScale3D', {}).get('value', [1, 1, 1])
    matrix = np.eye(4)
    matrix[:3, :3] = ue_rotation(rotation) @ np.diag(scale)
    matrix[:3, 3] = location
    parent = props.get('AttachParent', {}).get('reference_index', 0)
    if parent:
        matrix = component_matrix(package, parent, visited + (index,)) @ matrix
    return matrix


def blender_matrix(package, index):
    convert = np.diag([.01, -.01, .01, 1])
    return convert @ component_matrix(package, index) @ np.linalg.inv(convert)


def main():
    from scipy.spatial import cKDTree
    packages = json.loads((SOURCE / 'plain-chunk82/package-metadata.json').read_text(encoding='utf-8'))['packages']
    seq = json.loads((SOURCE / 'sequential-resource-records.json').read_text(encoding='utf-8'))['targets'][0]['records']
    heads = [i for i, a in enumerate(seq[:2621]) if a['encrypted']]
    manifest = json.loads((OLD / 'mesh-manifest.json').read_text(encoding='utf-8'))
    meshes = {int(m['id'].split('-')[1]): m for m in manifest['meshes']}
    audit = json.loads((SOURCE / 'plain-chunk82/hlod-layout-audit.json').read_text(encoding='utf-8'))
    hlod_vertices = np.concatenate([np.load(OLD / meshes[int(a['id'].split('-')[1])]['geometry'])['vertices']
                                   for a in audit['associations'] if a['group'] == '/Game/Maps/BuildMaps/Cracked'])
    tree = cKDTree(hlod_vertices)
    refs = sorted({p['value'].split('.')[0] for a in packages for e in a['exports'] for p in e.get('properties', [])
                   if p['name'] == 'StaticMesh' and p['value'].startswith('/Game/Maps/BuildMaps/Cracked/Batch/POI/')}, key=str.lower)
    results = []
    # Offset is a HYPOTHESIS, to be cross-validated with original placed geometry.
    for i, ref in enumerate(refs):
        if not ('SM_BatchH0_' in ref and '_Building_' in ref):
            continue
        group_start, group_end = heads[403+i:405+i]
        choices = [meshes[n] for n in range(group_start+1, group_end) if n in meshes]
        if not choices:
            continue
        info = max(choices, key=lambda m: m['vertex_count'])
        low_info = min(choices, key=lambda m: m['vertex_count'])
        vertices = np.load(OLD / info['geometry'])['vertices']
        low_vertices = np.load(OLD / low_info['geometry'])['vertices']
        for package in packages:
            for index, export in enumerate(package['exports'], 1):
                props = {p['name']: p.get('value') for p in export.get('properties', [])}
                if props.get('StaticMesh', '').split('.')[0] != ref:
                    continue
                if 'Instanced' in export['class']:
                    continue
                matrix = blender_matrix(package, index)
                world = vertices @ matrix[:3, :3].T + matrix[:3, 3]
                low_world = low_vertices @ matrix[:3, :3].T + matrix[:3, 3]
                distances = tree.query(low_world)[0]
                result = {'candidate_asset_path': ref, 'mesh_id': info['id'], 'low_mesh_id': low_info['id'],
                          'package_record': package['record'], 'component_export_index': index,
                          'component_class': export['class'], 'component_name': export['name'],
                          'matrix_blender': matrix.tolist(), 'world_bounds': [world.min(axis=0).tolist(), world.max(axis=0).tolist()],
                          'low_lod_vertex_nearest_hlod_m_quantiles': np.quantile(distances, [0, .1, .25, .5, .75, .9, 1]).tolist(),
                          'fraction_low_vertices_within_20cm': float(np.mean(distances < .2)),
                          'fraction_low_vertices_within_1m': float(np.mean(distances < 1))}
                results.append(result)
    (OUT / 'detail-association-candidates.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
    for r in results:
        print(r['mesh_id'], r['candidate_asset_path'].rsplit('/', 1)[-1][:78],
              'within20cm', round(r['fraction_low_vertices_within_20cm'], 3),
              'q', np.round(r['low_lod_vertex_nearest_hlod_m_quantiles'], 2).tolist(), flush=True)


if __name__ == '__main__':
    main()
