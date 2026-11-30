"""Parse bounded tagged GeneBatch settings using numeric fields, not guessed names.

Name tables are unavailable for these assets. Structural parsing preserves IDs
and proves exact array/struct spans; it does not claim recovered property names.
"""
import collections
import json
from pathlib import Path
import struct

from inspect_cracked_atlas_parameters import walk

BASE=Path(__file__).resolve().parents[1]
RAW=BASE/'resources'/'backup-20261109111225'/'plain-chunk82'
OUT=BASE/'resources'/'cracked-material-work'


class TaggedReader:
    def __init__(self,data,none,types,array_kind=23,struct_kind=155,str_kind=154,soft_kind=148):
        self.data,self.none,self.types=data,none,types
        self.array_kind,self.struct_kind=array_kind,struct_kind
        self.str_kind,self.soft_kind=str_kind,soft_kind
        self.stats=collections.Counter()

    def fields(self,start,end,depth=0):
        if depth>20:
            raise ValueError('Depth bound')
        rows=walk(self.data,start,self.types,limit=end,none_index=self.none)
        result=[]
        for row in rows:
            value=self.value(row,depth+1)
            result.append({**row,'value':value})
            self.stats['tags']+=1
        stop=rows[-1]['end'] if rows else start
        if stop+8!=end or struct.unpack_from('<ii',self.data,stop)!=(self.none,0):
            raise ValueError(f'Tags do not fill bounded struct: {start}:{end}, stopped {stop}')
        self.stats['tagged_structs']+=1
        return result

    def element_fields(self,start,end,depth):
        rows=walk(self.data,start,self.types,limit=end,none_index=self.none)
        stop=rows[-1]['end'] if rows else start
        if stop+8>end or struct.unpack_from('<ii',self.data,stop)!=(self.none,0):
            raise ValueError(f'Element lacks terminator at {start}:{end}, stopped {stop}')
        result=[]
        for row in rows:
            result.append({**row,'value':self.value(row,depth+1)})
            self.stats['tags']+=1
        self.stats['tagged_structs']+=1
        return result,stop+8

    def value(self,row,depth):
        body,end,size,kind=row['body'],row['end'],row['size'],row['type_index']
        raw=self.data[body:end]
        if row['extra']==24:
            struct_id=struct.unpack_from('<i',self.data,row['offset']+24)[0]
            try:
                return {'struct_name_index':struct_id,'fields':self.fields(body,end,depth)}
            except ValueError:
                if size>64:
                    raise
                self.stats['native_structs']+=1
                return {'struct_name_index':struct_id,'raw_hex':raw.hex(),
                        'float32_values':list(struct.unpack('<'+'f'*(size//4),raw)) if size%4==0 and size<=64 else None}
        if row['extra']==8 and kind==self.array_kind:
            inner=struct.unpack_from('<i',self.data,row['offset']+24)[0]
            count=struct.unpack_from('<i',raw)[0]
            if not 0<=count<=100000:
                raise ValueError('Unbounded array count')
            result={'inner_type_index':inner,'count':count,'offset':body}
            if count==0 and size==4:
                result['items']=[]
                return result
            if inner==self.struct_kind:
                meta_pos=body+4
                n,number,k,kn,span,array=struct.unpack_from('<6i',self.data,meta_pos)
                assert n==row['name_index'] and number==kn==array==0 and k==self.struct_kind
                assert self.data[meta_pos+48]==0
                cursor=meta_pos+49
                assert cursor+span==end,(body,cursor,span,end)
                items=[]
                if count and span//count in (4,8,12,16) and span%count==0 and struct.unpack_from('<ii',self.data,cursor)!=(self.none,0):
                    stride=span//count
                    items=[{'ordinal':i,'raw_hex':self.data[cursor+i*stride:cursor+(i+1)*stride].hex(),
                            'float32_values':list(struct.unpack_from('<'+'f'*(stride//4),self.data,cursor+i*stride))} for i in range(count)]
                    cursor=end
                    self.stats['native_struct_arrays']+=1
                else:
                    for i in range(count):
                        fields,cursor=self.element_fields(cursor,end,depth)
                        items.append({'ordinal':i,'fields':fields})
                assert cursor==end,(body,cursor,end)
                result['items']=items
                result['struct_name_index']=struct.unpack_from('<i',self.data,meta_pos+24)[0]
                self.stats['struct_arrays']+=1
            elif inner==self.soft_kind and size==4+count*12:
                result['soft_references']=[list(struct.unpack_from('<iii',raw,4+i*12)) for i in range(count)]
            elif size==4+count*4:
                result['integer_values']=list(struct.unpack_from('<'+'i'*count,raw,4))
            else:
                result['raw_hex']=raw.hex()
            return result
        if kind==self.str_kind:
            n=struct.unpack_from('<i',raw)[0]
            assert 4+(n if n>=0 else -n*2)==size,(body,n,size)
            return (raw[4:-1].decode('utf-8') if n>0 else raw[4:-2].decode('utf-16-le')) if n else ''
        if kind==self.soft_kind and size==12:
            return {'soft_reference_name_index':list(struct.unpack('<iii',raw))}
        if size==4:
            return {'integer':struct.unpack('<i',raw)[0],'float32':struct.unpack('<f',raw)[0]}
        if size==8:
            return {'name_index_candidate':list(struct.unpack('<ii',raw))}
        return {'raw_hex':raw.hex()}


def summaries(fields,path='root'):
    result=[]
    for field in fields:
        key=path+'/'+str(field['name_index'])
        value=field['value']
        if isinstance(value,dict) and 'fields' in value:
            result+=summaries(value['fields'],key)
        elif isinstance(value,dict) and 'count' in value:
            result.append({'path':key,'count':value['count'],'offset':value['offset'],
                           'struct_id':value.get('struct_name_index'),'bytes':field['size']})
            for item in value.get('items',[]):
                if 'fields' in item:
                    result+=summaries(item['fields'],key+f"[{item['ordinal']}]")
    return result


def numeric_parameters(fields,path='root'):
    values=[]
    for field in fields:
        key=path+'/'+str(field['name_index'])
        value=field['value']
        if not isinstance(value,dict):
            continue
        if value.get('float32_values') is not None:
            values.append({'path':key,'values':value['float32_values'],'offset':field['body']})
        if 'fields' in value:
            values+=numeric_parameters(value['fields'],key)
        for item in value.get('items',[]):
            item_key=key+f"[{item['ordinal']}]"
            if 'fields' in item:
                values+=numeric_parameters(item['fields'],item_key)
            elif item.get('float32_values') is not None:
                values.append({'path':item_key,'values':item['float32_values']})
    return values


def main():
    records=[]
    for record in (2365,):
        source=next(RAW.glob(f'record-{record:05}-*.bin'))
        data=source.read_bytes()
        root=walk(data)
        stop=root[-1]['end']
        none,num=struct.unpack_from('<ii',data,stop)
        assert num==0 and stop+16==len(data) and data[-4:]==b'\xc1\x83\x2a\x9e'
        reader=TaggedReader(data,none,{154:0,137:0,155:24,148:0,23:8,54:1,105:0,78:0})
        fields=reader.fields(0,stop+8)
        arrays=summaries(fields)
        item={'source':source.name,'none_name_index':none,'fields':fields,'stats':dict(reader.stats),'array_summary':arrays,
              'property_names_not_recovered':True,'original_material_mapping_complete':False}
        records.append(item)
        print(json.dumps({'source':source.name,'none_name_index':none,'stats':dict(reader.stats),'array_count':len(arrays)},indent=2))
    (OUT/'gene-batch-settings-numeric-fields.json').write_text(json.dumps(records,indent=2),encoding='utf-8')
    materials=[]
    failures=[]
    candidate_sources=[]
    for source in sorted(RAW.glob('record-*.bin')):
        source_number=int(source.name.split('-')[1])
        if not (source_number<878 or 2383<=source_number<2407 or 12979<=source_number<13012):
            continue
        with source.open('rb') as handle:
            head=handle.read(29)
        if len(head)==29 and struct.unpack_from('<i',head,16)[0]==4 and -200000<struct.unpack_from('<i',head,25)[0]<0:
            candidate_sources.append(source)
    for source in candidate_sources:
        record=int(source.name.split('-')[1])
        data=source.read_bytes()
        initial=walk(data)
        possible_arrays=collections.Counter(r['type_index'] for r in initial if r['extra'] in (8,16) and r['size']>=53)
        possible_structs=collections.Counter(r['type_index'] for r in initial if r['extra']==24)
        if not possible_arrays or not possible_structs:
            failures.append({'record':record,'reason':'No unambiguous top-level array/struct kinds'})
            continue
        array_kind=possible_arrays.most_common(1)[0][0]
        struct_kind=possible_structs.most_common(1)[0][0]
        types={array_kind:8,struct_kind:24}
        initial=walk(data,known=types)
        stop=initial[-1]['end']
        none,number=struct.unpack_from('<ii',data,stop)
        if number!=0 or not 0<=none<1000:
            failures.append({'record':record,'reason':'No terminator after top-level fields'})
            continue
        reader=TaggedReader(data,none,types,array_kind,struct_kind,None,None)
        try:
            fields=reader.fields(0,stop+8)
            materials.append({'source':source.name,'none_name_index':none,'array_kind':array_kind,'struct_kind':struct_kind,
                              'fields':fields,'stats':dict(reader.stats),'native_tail_bytes':len(data)-stop-8,
                              'numeric_vector_parameters':numeric_parameters(fields)})
        except (ValueError,AssertionError,struct.error) as error:
            failures.append({'record':record,'reason':str(error)})
    (OUT/'material-instances-numeric-parameters.json').write_text(json.dumps({'materials':materials,'failures':failures},indent=2),encoding='utf-8')
    print(json.dumps({'material_instances_parsed':len(materials),'failures':failures[:6],
                      'first_parameter_arrays':[[{'name_index':r['name_index'],'count':r['value'].get('count')} for r in m['fields'] if isinstance(r['value'],dict) and 'count' in r['value']] for m in materials[:3]]},indent=2))
    root_array_sizes=[]
    for m in materials:
        arrays=[{'field':r['name_index'],'count':r['value']['count']} for r in m['fields'] if isinstance(r['value'],dict) and r['value'].get('items') and 'float32_values' in r['value']['items'][0]]
        root_array_sizes.append({'source':m['source'],'arrays':arrays,'max_count':max((r['count'] for r in arrays),default=0)})
    print('LARGEST ROOT ARRAYS',json.dumps(sorted(root_array_sizes,key=lambda r:r['max_count'],reverse=True)[:12],indent=2))
    identity_arrays=[]
    for m in materials:
        for field in m['fields']:
            value=field['value']
            if not isinstance(value,dict) or not value.get('items') or 'float32_values' not in value['items'][0]:
                continue
            flat=[v for item in value['items'] for v in item['float32_values']]
            positive=[v for v in flat if v>0]
            if len(positive)>20 and all(abs(v-(i+.1))<.002 for i,v in enumerate(positive)):
                identity_arrays.append({'source':m['source'],'field':field['name_index'],'identity_count':len(positive)})
    print('IDENTITY TABLES',json.dumps(identity_arrays,indent=2))


if __name__=='__main__':
    main()
