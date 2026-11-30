"""Read-only inventory of plaintext texture formats and material references."""
import collections
import json
from pathlib import Path
import re
import struct

BASE=Path(__file__).resolve().parents[1]
RAW=BASE/'resources'/'backup-20261109111225'/'plain-chunk82'
OUT=BASE/'resources'/'cracked-material-work'


def main():
    OUT.mkdir(exist_ok=True)
    packages=json.loads((RAW/'package-metadata.json').read_text(encoding='utf-8'))['packages']
    placement=json.loads((BASE/'resources'/'exports-cracked-detailed-v2'/'assembly-manifest.json').read_text())
    chosen={(r['package_record'],r['component_export_index']) for r in placement['instances']}
    references=collections.Counter()
    overrides=[]
    material_names=set()
    for p in packages:
        for name in p['names']:
            if name.startswith('/Game/') and any(s in name.lower() for s in ('/material','/texture','/mi_','/t_')):
                material_names.add(name)
        for imp in p['imports']:
            if 'Material' in imp['class'] or 'Texture' in imp['class']:
                references[(imp['class'],imp['path'])]+=1
        data=None
        for idx,e in enumerate(p['exports'],1):
            if (p['record'],idx) not in chosen:
                continue
            for prop in e.get('properties',[]):
                if 'Material' not in prop['name']:
                    continue
                if data is None:
                    data=(RAW/p['export_source']).read_bytes()
                raw=data[prop['data_offset']:prop['data_offset']+prop['size']]
                row={'package':p['record'],'component':idx,'property':prop,'bytes_hex':raw[:128].hex()}
                if prop.get('inner_type')=='ObjectProperty' and len(raw)>=4:
                    count=struct.unpack_from('<i',raw)[0]
                    if 0<=count<1000 and len(raw)==4+count*4:
                        ids=struct.unpack_from('<'+'i'*count,raw,4)
                        row['resolved_imports']=[p['imports'][-i-1]['path'] if i<0 else f'export:{i}' for i in ids]
                overrides.append(row)
    textures=[]
    for path in sorted(RAW.glob('record-*.bin')):
        data=path.read_bytes()
        for m in re.finditer(rb'PF_[A-Za-z0-9_]+\x00',data):
            textures.append({'source':path.name,'format':m.group()[:-1].decode('ascii'),'format_offset':m.start(),
                             'bytes':len(data),'prefix_hex':data[max(0,m.start()-48):m.start()].hex(),
                             'suffix_hex':data[m.end():m.end()+128].hex()})
    result={'source_scope':'Only already-extracted plaintext records; no decryption',
            'format_counts':dict(collections.Counter(r['format'] for r in textures)),
            'texture_records':textures,'material_references':[{'class':k[0],'path':k[1],'uses':v} for k,v in references.items()],
            'material_names':sorted(material_names),'component_overrides':overrides}
    (OUT/'source-inspection.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps({'format_counts':result['format_counts'],'material_references':len(references),
                      'material_names':len(material_names),'component_overrides':len(overrides),
                      'example_names':sorted(material_names)[:12],
                      'texture_examples':textures[:4],'override_examples':overrides[:2]},indent=2))


if __name__=='__main__':
    main()
