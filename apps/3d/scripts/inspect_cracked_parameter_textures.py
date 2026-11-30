"""Find plaintext texture data that could hold material lookup parameters."""
import collections
import json
from pathlib import Path
import struct

BASE=Path(__file__).resolve().parents[1]
WORK=BASE/'resources'/'cracked-material-work'


def main():
    source=json.loads((WORK/'source-inspection.json').read_text())
    rows=[]
    for record in source['texture_records']:
        prefix=bytes.fromhex(record['prefix_hex'])
        if len(prefix)<16:
            continue
        w,h,z,n=struct.unpack_from('<4i',prefix,len(prefix)-16)
        if not (1<=w<=32768 and 1<=h<=32768 and 1<=z<=8192):
            continue
        rows.append({'source':record['source'],'format':record['format'],'width':w,'height':h,'slices':z,
                     'format_offset':record['format_offset'],'bytes':record['bytes']})
    small=[r for r in rows if (min(r['width'],r['height'])<=16 or r['width']&(r['width']-1) or r['height']&(r['height']-1)) and r['format'] not in ('PF_G16','PF_ETC2_RGBA')]
    result={'texture_dimensions':rows,'lookup_candidates':small,'names_and_binding_unverified':True}
    (WORK/'parameter-texture-candidates.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps({'formats':dict(collections.Counter(r['format'] for r in rows)),
                      'uncompressed_sizes':dict(collections.Counter(f"{r['width']}x{r['height']}x{r['slices']}" for r in rows if r['format']=='PF_B8G8R8A8')),
                      'lookup_candidates':small},indent=2))


if __name__=='__main__':
    main()
