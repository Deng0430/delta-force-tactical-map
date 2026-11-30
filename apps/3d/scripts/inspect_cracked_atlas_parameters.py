"""Bounded structural tag inspection without an encrypted asset name table."""
import json
from pathlib import Path
import struct

BASE=Path(__file__).resolve().parents[1]
RAW=BASE/'resources'/'backup-20261109111225'/'plain-chunk82'
OUT=BASE/'resources'/'cracked-material-work'


def walk(data,pos=0,known=None,depth=0,limit=None,none_index=None):
    known={} if known is None else known
    limit=len(data) if limit is None else limit
    if none_index is not None and pos+8<=limit and struct.unpack_from('<ii',data,pos)==(none_index,0):
        return []
    if depth>200 or pos+25>limit:
        return []
    name,num,kind,kindnum,size,array=struct.unpack_from('<iiiiii',data,pos)
    if not(0<=name<10000 and num==0 and 0<=kind<10000 and kindnum==0 and 0<=size<=limit-pos and array==0):
        return []
    candidates=[]
    for extra in (0,8,16,24,1):
        if kind in known and known[kind]!=extra:
            continue
        if size==0 and extra!=1:
            continue
        if size and extra==1:
            continue
        if extra in (8,16,24):
            if pos+24+extra>=limit:
                continue
            a,b=struct.unpack_from('<ii',data,pos+24)
            if not(0<=a<10000 and b==0):
                continue
        guid=pos+24+extra
        if guid>=limit or data[guid] not in (0,1):
            continue
        body=guid+1+(16 if data[guid] else 0)
        end=body+size
        if end>limit:
            continue
        more=walk(data,end,{**known,kind:extra},depth+1,limit,none_index)
        row={'offset':pos,'name_index':name,'type_index':kind,'extra':extra,'size':size,'body':body,'end':end,
             'prefix_hex':data[body:min(body+48,end)].hex()}
        candidates.append([row]+more)
    return max(candidates,key=lambda c:(len(c),c[-1]['end']),default=[])


def main():
    result=[]
    for record in list(range(743,878,2))+[2365,2367]:
        files=list(RAW.glob(f'record-{record:05}-*.bin'))
        if len(files)!=1:
            continue
        data=files[0].read_bytes()
        rows=walk(data)
        for row in rows:
            if row['size']>=4:
                row['first_int']=struct.unpack_from('<i',data,row['body'])[0]
            if record in (2365,2367) and row['extra']==24:
                row['nested_tags']=walk(data,row['body'])
                for child in row['nested_tags']:
                    child['first_int']=struct.unpack_from('<i',data,child['body'])[0] if child['size']>=4 else None
        result.append({'source':files[0].name,'bytes':len(data),'structural_tags':rows,
                       'name_table_available':False})
    (OUT/'atlas-parameter-inspection.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    for item in result:
        if int(item['source'].split('-')[1])<801 or any(r['extra']==8 and r['size']>10000 for r in item['structural_tags']):
            print(item['source'],len(item['structural_tags']),[(r['type_index'],r['extra'],r['size'],r.get('first_int'),r['body']) for r in item['structural_tags']])
        if int(item['source'].split('-')[1]) in (2365,2367):
            for row in item['structural_tags']:
                if 'nested_tags' in row:
                    print('NESTED',row['body'],[(r['type_index'],r['extra'],r['size'],r.get('first_int'),r['body']) for r in row['nested_tags']])


if __name__=='__main__':
    main()
