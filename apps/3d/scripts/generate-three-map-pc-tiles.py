"""Publish Q80 native minimaps with only verified, lossless pixel rotation."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
from pathlib import Path
import tempfile

from PIL import Image
from lib.basemap_webp import WEBP_CODEC,WEBP_COMPRESSION,encode_basemap_tile,publish_basemap

ROOT=Path(__file__).resolve().parents[1]
SOURCE=ROOT/'resources/pc-1.101.37119.18/map-basemaps-20261112'
MAPS={'ascent':[-80,300,0,-230],'flashpoint':[-80,250,0,-230],'stormeye':[-80,300,0,-230]}


def main(key):
    source=SOURCE/key;record=json.loads((source/'native-mip-recovery.json').read_text('utf-8'))
    registration=json.loads((source/'pixel-registration.json').read_text('utf-8'))
    if not registration['nativePixelsCanReplaceAfterLosslessRightAngleRotation']:
        raise ValueError('Unverified basemap geometry; refuse publishing')
    angle=registration['clockwisePixelRotationDegrees'];images={};levels=[];sources=[]
    rotate={0:None,90:Image.Transpose.ROTATE_270,180:Image.Transpose.ROTATE_180,270:Image.Transpose.ROTATE_90}[angle]
    west,east,north,south=MAPS[key]
    for native in record['levels']:
        file=source/native['file'];assert hashlib.sha256(file.read_bytes()).hexdigest()==native['sha256']
        image=Image.open(file).convert('RGB')
        if rotate is not None:image=image.transpose(rotate)
        size=image.width;assert image.height==size and size in (2048,4096)
        z=int(math.log2(size/256));images[z]=image
        x0,x1=math.floor(west*2**z/256),math.ceil(east*2**z/256)-1
        y0,y1=math.floor(-north*2**z/256),math.ceil(-south*2**z/256)-1
        levels.append(dict(zoom=z,sourceSize=size,nativeMip=native['mip'],minX=x0,maxX=x1,minY=y0,maxY=y1))
        sources.append(dict(zoom=z,nativeMip=native['mip'],size=size,sourceSha256=native['sha256'],
                            clockwisePixelRotationDegrees=angle,orientedRgbSha256=hashlib.sha256(image.tobytes()).hexdigest()))
    destination=ROOT/'public/maps'/(key+'-pc-q80-v1');destination.parent.mkdir(parents=True,exist_ok=True)
    jobs=[(l['zoom'],x,y) for l in levels for y in range(l['minY'],l['maxY']+1) for x in range(l['minX'],l['maxX']+1)]
    with tempfile.TemporaryDirectory(prefix='.'+key+'-pc-q80-',dir=destination.parent) as temporary:
        staging=Path(temporary)/'tiles';staging.mkdir()
        def one(job):
            z,x,y=job;crop=images[z].crop((x*256,y*256,(x+1)*256,(y+1)*256))
            return encode_basemap_tile(crop,staging/f'{z}_{x}_{y}.webp')
        with ThreadPoolExecutor(max_workers=4) as pool:tiles=list(pool.map(one,jobs))
        manifest=dict(format='deltaforce-local-basemap',version=1,mapId=key,sourcePlatform='pc',sourceAsset=record['sourceAsset'],
            crs='Leaflet CRS.Simple',mapBounds=dict(west=west,east=east,north=north,south=south),
            codec=WEBP_CODEC,compression=WEBP_COMPRESSION,tileSize=256,minNativeZoom=min(images),maxNativeZoom=max(images),
            sources=sources,levels=levels,tiles=tiles,
            resampling='none; native pixel crop with lossless right-angle rotation only',
            registration='z4: oriented source pixel x,y -> lng=x/16,lat=-y/16; no gameplay coordinate changes',
            pixelRegistration=registration)
        (staging/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
        publish_basemap(staging,destination)
    print('Q80_PUBLISHED',key,len(tiles),'tiles',sum(t['bytes'] for t in tiles),'bytes',flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--map',choices=MAPS,required=True);main(p.parse_args().map)
