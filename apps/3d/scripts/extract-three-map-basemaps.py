"""Recover named PC minimap rasters and their actual world calibration."""
import argparse
import collections
import gzip
import hashlib
import json
from pathlib import Path
import re
import sys

sys.dont_write_bytecode=True
import numpy as np
from PIL import Image

from project_paths import RESOURCES
import extract_pc_trench as extraction
from read_plain_unreal_packages import read_package,read_properties
from recover_pc_commander_config import PcTableDecoder
from list_plain_pak_assets import Cursor

ROOT=RESOURCES/'pc-1.101.37119.18/map-basemaps-20261112'
MAPS={
    'ascent':dict(name='攀升',world='Iceland',ids=[54,601],fallback='MapInfoConfig_IceLand'),
    'flashpoint':dict(name='临界点',world='Gibraltar',ids=[75,603],fallback='MapInfoConfig_Gibraltar_Breakthrough'),
    'stormeye':dict(name='风暴眼',world='NavalBattle',ids=[302,608],fallback='MapInfoNavalBattle_Breakthrough'),
}


def write(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')


class Decoder(PcTableDecoder):
    def value(self,tag,depth):
        if tag['type']=='ArrayProperty' and tag['inner_type']=='StructProperty' and tag['size']>4:
            cur=Cursor(self.data,tag['data_offset']);end=cur.pos+tag['size'];count=cur.number('i')
            self.fname(cur);kind=self.fname(cur);size,index=cur.number('i'),cur.number('i');native=self.fname(cur)
            cur.read(16);guid=cur.number('B')
            if native in ('IntPoint','IntVector'):
                width=2 if native=='IntPoint' else 3
                assert kind=='StructProperty' and index==guid==0 and size==count*width*4 and cur.pos+size==end
                return [[cur.number('i') for _ in range(width)] for _ in range(count)]
        if tag['name'] in ('SubTexture','BackupTextures') and tag['type']=='MapProperty':
            cur=Cursor(self.data,tag['data_offset']);end=cur.pos+tag['size'];assert cur.number('i')==0
            result=[]
            for _ in range(cur.number('i')):
                key=[cur.number('i') for _ in range(3)]
                value=self.soft(cur) if tag['value_type']=='SoftObjectProperty' else self.resolve(cur.number('i'))
                result.append(dict(key=key,value=value))
            assert cur.pos==end;return result
        return super().value(tag,depth)


def manager():
    extraction.OUT=ROOT
    ROOT.mkdir(parents=True,exist_ok=True)
    assets=extraction.Assets()
    extra=RESOURCES/'pc-1.101.37119.18/map-index-extension-20261112/indexes'
    assets.files=list(dict.fromkeys(assets.files+sorted(extra.glob('*.json.gz'))))
    return assets


def decode(assets,ref):
    stem=extraction.source_path(ref)
    header=assets.manifest[(stem+'.uasset').casefold()]
    body=assets.manifest[(stem+'.uexp').casefold()]
    a=(ROOT/header['file']).read_bytes();b=(ROOT/body['file']).read_bytes()
    assert hashlib.sha256(a).hexdigest()==header['sha256'] and hashlib.sha256(b).hexdigest()==body['sha256']
    package,fname,resolve=read_package(a);decoder=Decoder(package,b,fname,resolve)
    exports=[]
    for obj in package['exports']:
        start=obj['serial_offset']-len(a);tags,end=read_properties(b,start,start+obj['serial_size'],fname,resolve)
        values={};errors=[]
        for tag in tags:
            try:values[tag['name']]=decoder.value(tag,0)
            except (ValueError,AssertionError,KeyError,IndexError) as err:errors.append(dict(field=tag['name'],error=str(err)))
        exports.append(dict(name=obj['name'],class_name=obj['class'],values=values,errors=errors,native_offset=end))
    return dict(asset=ref.split('.')[0],header_sha256=header['sha256'],payload_sha256=body['sha256'],exports=exports)


def configs(assets,key):
    spec=MAPS[key];out=ROOT/key;out.mkdir(exist_ok=True)
    tables=json.loads((RESOURCES/'pc-1.101.37119.18/named-commander-resources/decoded-tables.json').read_text('utf-8'))
    table=next(t for t in tables if Path(t['path']).stem=='MapInfo')
    rows=[r for r in table['rows'] if r.get('MapConfigMapID') in spec['ids']]
    refs={r['MapInfoConfigPath'] for r in rows}
    if not refs:refs={'/Game/BluePrints/Map/MapInfoConfig/'+spec['fallback']}
    assets.extract_entries(assets.package_files(refs),'MapInfo '+key)
    packages=[]
    for ref in sorted(refs):
        if (extraction.source_path(ref)+'.uasset').casefold() not in assets.manifest:
            print('MAP_INFO_UNAVAILABLE',key,ref,flush=True);continue
        package=decode(assets,ref);write(out/(ref.split('.')[0].rsplit('/',1)[-1]+'.json'),package);packages.append(package)
    result=dict(mapId=key,mapName=spec['name'],sourcePlatform='pc',rows=rows,mapInfoPackages=packages)
    write(out/'map-info-summary.json',result)
    for package in packages:
        for obj in package['exports']:
            print('MAP_INFO',key,package['asset'],json.dumps(obj['values'],ensure_ascii=False),flush=True)
    return result


def compose(assets,key):
    out=ROOT/key
    summary=json.loads((out/'map-info-summary.json').read_text('utf-8'))
    if not summary['mapInfoPackages']:raise ValueError('The PC installation has no native MapInfo for this map')
    base=summary['mapInfoPackages'][0]['exports'][0]['values']
    ref=base.get('ClipMapBaseMap_HD',base.get('ClipMapBaseMap'))
    if not ref:raise ValueError('No native ClipMap reference')
    assets.extract_entries(assets.package_files([ref]),'Native ClipMap '+key)
    config=decode(assets,ref);write(out/'clipmap-config.json',config)
    obj=next(e for e in config['exports'] if e['values'].get('SubTexture'))
    values=obj['values'];refs=[]
    for item in values['SubTexture']:
        match=re.search(r'/Mip(\d+)_y(-?\d+)_x(-?\d+)\.',item['value'])
        if not match:raise ValueError('Unrecognized native clip tile name: '+item['value'])
        mip,y,x=map(int,match.groups());assert item['key']==[x,y,mip]
        if mip<=1:refs.append((mip,x,y,item['value']))
    entries=assets.package_files([x[3] for x in refs]);assets.extract_entries(entries,'Native minimap pixels '+key)
    import pc_texture_io
    pc_texture_io.OUT=ROOT
    levels=[]
    for mip in sorted({x[0] for x in refs}):
        source_refs=[v for v in refs if v[0]==mip]
        width,height=[max(1,n>>mip) for n in values['OriginTextureSize']]
        image=Image.new('RGBA',(width,height));coverage=set();evidence=[]
        for _,x,y,path in source_refs:
            pixels,info=pc_texture_io.Reader(path,assets.manifest).decode(16384)
            assert len(pixels)==1 and len(pixels.shape)==4
            tile=Image.fromarray(pixels[0]);tw,th=tile.size
            assert (x,y) not in coverage;coverage.add((x,y));image.paste(tile,(x*tw,y*th))
            evidence.append(dict(x=x,y=y,asset=path,dimensions=[tw,th],source_sha256=info['source_sha256']))
        assert coverage=={(x,y) for x in range((width+tw-1)//tw) for y in range((height+th-1)//th)}
        file=out/(MAPS[key]['name']+f'_PC原始底图_{width}.png');image.save(file,optimize=True)
        levels.append(dict(mip=mip,file=file.name,size=[width,height],nativeTileSize=[tw,th],nativeTileCount=len(coverage),
                           sha256=hashlib.sha256(file.read_bytes()).hexdigest(),rgbSha256=hashlib.sha256(image.convert('RGB').tobytes()).hexdigest(),tiles=evidence))
    result=dict(mapId=key,mapName=MAPS[key]['name'],sourcePlatform='pc',sourceAsset=ref.split('.')[0],levels=levels,
                worldCenter=base.get('WorldCenter'),worldExtent=base.get('WorldExtent'),miniMapSceneRotation=base.get('MiniMapSceneRotation'),
                exactNativePixels=True,resampled=False)
    write(out/'native-mip-recovery.json',result)
    print('NATIVE_MAP_DONE',key,[(l['size'],l['nativeTileCount']) for l in levels],flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--map',choices=MAPS,required=True)
    parser.add_argument('--stage',choices=('config','compose'),required=True);args=parser.parse_args()
    assets=manager()
    try:
        if args.stage=='config':configs(assets,args.map)
        else:compose(assets,args.map)
    finally:assets.checkpoint()
