"""Inspect source ID ranges, atlas candidates and terrain parameter anchors."""
import argparse
import collections
import json
import re
import sys

import numpy as np

sys.dont_write_bytecode = True
from project_paths import RESOURCES


def inspect(key):
    root = RESOURCES/'maps'/key
    detail = json.loads((root/'detail-data/assembly-manifest.json').read_text(encoding='utf-8'))
    result = []
    for group in detail['groups']:
        values = []
        names = []
        for asset, item in detail['associations'].items():
            if not item['highest_batch_level'] or not asset.startswith(group['prefix']+'/'):
                continue
            attrs = np.load(root/'detail-data'/detail['mesh_definitions'][item['mesh_id']]['attributes'], allow_pickle=False)
            if re.fullmatch(r'SM_BatchH0_[0-9A-Fa-f]{32}', asset.rsplit('/',1)[-1]) and len(attrs['colours']):
                values.extend(attrs['colours'][:,3][attrs['colours'][:,3]<255].tolist())
                names.append(asset.rsplit('/',1)[-1])
        result.append({'prefix':group['prefix'], 'hashed_h0_meshes':len(names),
                       'alpha_ids':sorted(set(values)), 'mesh_count':group['h0_count']})
    numeric = json.loads((root/'material-data/numeric-materials.json').read_text(encoding='utf-8'))
    identities = [{'record':m['record'],'identities':m['identity_tables'],
        'structured_arrays': [{'field':f['name_index'],'count':f['value']['count'],
            'children':[[{'field':row['name_index'],'count':row['value'].get('count'),
                          'first':str(row['value'])[:180]} for row in item['fields']]
                        for item in f['value']['items'][:4]]}
            for f in m['fields'] if isinstance(f.get('value'),dict) and f['value'].get('items') and
                all('fields' in item for item in f['value']['items'])],
        'arrays':[{'field':a['field'],'count':a['count'],'first':a['vectors'][:4]} for a in m['native_arrays'] if a['count']<=4]}
        for m in numeric['materials'] if m['identity_tables']]
    packages = json.loads((root/'plain-main/package-metadata.json').read_text(encoding='utf-8'))['packages']
    terrain = [{'record':p['record'], 'properties':[row for e in p['exports'] for row in e.get('properties',[]) if row['name'] in ('LayerParameters','Weightmap','WeightMap','BaseColorTextures','LayerTextures')],
                 'names': [n for n in p['names'] if any(t in n for t in ('Layer','Texture','Weight','Tilling','Parameter'))]}
               for p in packages if any(row['name']=='LayerParameters' for e in p['exports'] for row in e.get('properties',[]))]
    print(json.dumps({'map':key,'groups':result,'identities':identities,'terrain':terrain},ensure_ascii=False,indent=2),flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--map',required=True)
    inspect(parser.parse_args().map)
