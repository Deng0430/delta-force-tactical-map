"""Audit known level names, HLOD references and original transforms."""
import json
import collections
from pathlib import Path
import re


BASE = Path(__file__).resolve().parents[1]
ROOT = BASE / 'resources' / 'backup-20261109111225' / 'plain-chunk82'


def main():
    data = json.loads((ROOT / 'package-metadata.json').read_text(encoding='utf-8'))
    packages = data['packages']
    anchors = []
    hlods = []
    for package in packages:
        world = next((e['name'] for e in package['exports'] if e['class'] == '/Script/Engine.World'), None)
        names = [n for n in package['names'] if n.startswith('/Game/') and n.endswith('/' + world)] if world else []
        if len(names) == 1:
            anchors.append({'record': package['record'], 'name': names[0]})
        if world and re.fullmatch(r'HLOD0_\d+_-?\d+', world):
            exports = [{'name': e['name'], 'class': e['class'], 'outer': e['outer'], 'properties': e.get('properties', [])}
                       for e in package['exports'] if 'Component' in e['class'] or 'BuiltActor' in e['class']]
            hlods.append({'record': package['record'], 'map': names, 'world': world, 'exports': exports})
    order_errors = [(a, b) for a, b in zip(anchors, anchors[1:]) if a['name'].lower() > b['name'].lower()]
    refs = sorted({p['value'] for h in hlods for e in h['exports'] for p in e['properties'] if p['name'] == 'StaticMesh' and 'value' in p})
    manifest = json.loads((BASE / 'resources' / 'cracked-source-data' / 'mesh-manifest.json').read_text(encoding='utf-8'))
    first, last = min(h['record'] for h in hlods), max(h['record'] for h in hlods)
    next_anchor = next(a for a in anchors if a['record'] > last)
    buffers = [m for m in manifest['meshes'] if last < int(m['id'].split('-')[1]) < next_anchor['record']]
    groups = collections.defaultdict(list)
    for h in hlods:
        if len(h['map']) == 1:
            groups[h['map'][0].split('/Runtime/HLOD/')[0]].append(h)
    associations = []
    group_summaries = []
    for prefix, levels in groups.items():
        refs_in_group = sorted({p['value'] for h in levels for e in h['exports'] for p in e['properties'] if p['name'] == 'StaticMesh' and 'value' in p}, key=str.lower)
        upper = max(h['record'] for h in levels)
        after = next(a for a in anchors if a['record'] > upper)
        meshes = sorted([m for m in manifest['meshes'] if upper < int(m['id'].split('-')[1]) < after['record']], key=lambda m: int(m['id'].split('-')[1]))
        transforms = [p for h in levels for e in h['exports'] for p in e['properties'] if p['name'] in ('RelativeLocation', 'RelativeRotation', 'RelativeScale3D')]
        group_summary = {'prefix': prefix, 'level_count': len(levels), 'mesh_reference_count': len(refs_in_group),
                         'record_buffer_count': len(meshes), 'range': [upper, after['record']], 'explicit_transforms': transforms}
        group_summaries.append(group_summary)
        if len(meshes) != len(refs_in_group) or order_errors:
            continue
        for ref, mesh in zip(refs_in_group, meshes):
            grid = re.search(r'_X(-?\d+)_Y(-?\d+)_', ref)
            center = [(a + b) / 2 for a, b in zip(mesh['bounds_min_m'], mesh['bounds_max_m'])]
            tile_center = [int(grid[1]) * 128 + 64, -int(grid[2]) * 128 - 64] if grid else None
            error = max(abs(center[i] - tile_center[i]) for i in (0, 1)) if tile_center else None
            associations.append({'source': mesh['source'], 'id': mesh['id'], 'candidate_asset_path': ref.split('.')[0],
                                 'group': prefix, 'center_m': center, 'grid_center_m': tile_center,
                                 'max_center_distance_from_tile_center_m': error,
                                 'grid_center_matches_128m_cell': error is not None and error < 128,
                                 'name_from_direct_pak_index': False,
                                 'evidence': 'Matching bounded record group/reference counts; 999 plaintext path anchors in lexical order; tile-coordinate cross-check.'})
    report = {'level_name_anchors': len(anchors), 'lexical_order_violation_count': len(order_errors),
              'hlod_level_count': len(hlods), 'hlod_mesh_references': refs,
              'source_record_region': [first, last], 'next_anchor': next_anchor,
              'intervening_mesh_buffers': len(buffers), 'hlod_levels': hlods,
              'buffers': buffers, 'order_violation_examples': order_errors[:3]}
    report['group_summaries'] = group_summaries
    report['associations'] = associations
    report['association_count'] = len(associations)
    report['grid_coordinate_matches'] = sum(a['grid_center_matches_128m_cell'] for a in associations)
    (ROOT / 'hlod-layout-audit.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in report.items() if k not in ('hlod_mesh_references', 'hlod_levels', 'buffers', 'associations')}, indent=2))
    print(json.dumps({'first_associations': associations[:4]}, indent=2))


if __name__ == '__main__':
    main()
