"""Summarize plaintext geometry/texture clues without changing source data."""
import collections
import json
import re
import sys

sys.dont_write_bytecode = True
from project_paths import RESOURCES
from recover_map_layout import world_path


def inspect(key, world):
    root = RESOURCES / 'maps' / key
    raw = root / 'plain-main'
    packages = json.loads((raw / 'package-metadata.json').read_text(encoding='utf-8'))['packages']
    buffers = json.loads((raw / 'static-buffer-report.json').read_text(encoding='utf-8'))['buffers']
    sequence = json.loads((root / 'pak-records.json').read_text(encoding='utf-8'))['records']
    by_record = collections.defaultdict(list)
    for row in buffers:
        by_record[row['source_record']].append(row)
    heads = [r['record'] for r in sequence if r['encrypted']]
    groups = []
    for start, end in zip(heads, heads[1:] + [len(sequence)]):
        choices = [b for number in range(start+1, end) for b in by_record[number]]
        if choices:
            groups.append({'start': start, 'end': end, 'max_vertices': max(b['vertex_count'] for b in choices)})
    runs = []
    for row in groups:
        if not runs or runs[-1][-1]['end'] != row['start']:
            runs.append([])
        runs[-1].append(row)
    refs = collections.defaultdict(set)
    runtime = collections.Counter()
    terrain = []
    pcg_names = set()
    material_examples = []
    for package in packages:
        pcg_names.update(name.split('.')[0] for name in package['names']
                         if name.startswith('/Game/PCG/'+world+'/') and '/Meshes/' in name)
        path = world_path(package)
        names = [name for name in package['names'] if name.startswith('/Game/Maps/BuildMaps/'+world+'/Runtime/') and '.' not in name]
        for name in names:
            runtime[name.split('/Runtime/')[1].split('/')[0]] += 1
        for export in package['exports']:
            props = {p['name']: p.get('value') for p in export.get('properties', [])}
            if 'SM_BatchH0_' in str(props.get('StaticMesh', '')) and len(material_examples)<3:
                material_examples.append({'record': package['record'], 'mesh': props['StaticMesh'],
                    'material_properties': [p for p in export.get('properties', []) if 'aterial' in p['name']],
                    'material_names': [n for n in package['names'] if 'aterial' in n or '/Bake/' in n][:25]})
            if 'CDLOD' in export['class']:
                terrain.append({'record': package['record'], 'class': export['class'], 'path': path})
            for prop in export.get('properties', []):
                value = prop.get('value')
                if prop['name'] == 'StaticMesh' and isinstance(value, str):
                    if value.startswith('/Game/Maps/BuildMaps/'+world+'/Batch/') or value.startswith('/Game/PCG/'+world+'/'):
                        asset = value.split('.')[0]
                        prefix = asset.rsplit('/', 1)[0]
                        refs[prefix].add(asset)
    print(json.dumps({'map': key, 'packages': len(packages), 'buffers': len(buffers),
        'reference_groups': [{'prefix': prefix, 'count': len(values),
                              'h0': sum('SM_BatchH0_' in v for v in values), 'sample': sorted(values)[:3],
                              'candidate_runs': [[run[0]['start'], run[-1]['end'], len(run)] for run in runs if len(run)==len(values)]}
                             for prefix, values in sorted(refs.items())],
        'pcg_all_named_meshes': len(pcg_names),
        'pcg_named_unreferenced': sorted(pcg_names - set().union(*(v for p,v in refs.items() if p.startswith('/Game/PCG/'))))[:30],
        'runtime_prefixes': runtime, 'terrain_components': terrain[:20], 'material_examples':material_examples,
        'large_runs': [[run[0]['start'],run[-1]['end'],len(run)] for run in runs if len(run)>10]},
        ensure_ascii=False, indent=2), flush=True)


if __name__ == '__main__':
    inspect('fault', 'Fault')
    inspect('colosseum', 'Colosseum')
