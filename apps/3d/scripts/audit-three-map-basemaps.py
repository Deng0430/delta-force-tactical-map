"""Compare recovered native minimaps with the application's current CDN pixels."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
from pathlib import Path
import urllib.request

import cv2
import numpy as np
from PIL import Image

ROOT=Path(__file__).resolve().parents[1]
WORK=ROOT/'resources/pc-1.101.37119.18/map-basemaps-20261112'
LAYERS={'ascent':'map_pc','flashpoint':'map_ljd_pc','stormeye':'map_hdz'}
BASE='https://game.gtimg.cn/images/dfm/cp/a20240729directory/img'


def fetch(key):
    out=WORK/key;out.mkdir(parents=True,exist_ok=True)
    dest=out/'app-cdn-4096.png';meta=out/'app-cdn-source.json'
    if dest.exists() and meta.exists():return dest
    def one(job):
        x,y=job;url=f'{BASE}/{LAYERS[key]}/4_{x}_{y}.jpg'
        request=urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0'})
        with urllib.request.urlopen(request,timeout=25) as response:data=response.read()
        im=Image.open(io.BytesIO(data)).convert('RGB');assert im.size==(256,256)
        return x,y,im,dict(x=x,y=y,url=url,sha256=hashlib.sha256(data).hexdigest())
    image=Image.new('RGB',(4096,4096));records=[]
    with ThreadPoolExecutor(max_workers=10) as pool:
        for x,y,tile,record in pool.map(one,[(x,y) for y in range(16) for x in range(16)]):
            image.paste(tile,(x*256,y*256));records.append(record)
    image.save(dest,optimize=True)
    meta.write_text(json.dumps(dict(source='Current application Tencent CDN',tilePattern=f'{BASE}/{LAYERS[key]}/{{z}}_{{x}}_{{y}}.jpg',
        file=dest.name,sha256=hashlib.sha256(dest.read_bytes()).hexdigest(),zoom=4,size=[4096,4096],tiles=records),ensure_ascii=False,indent=2),encoding='utf-8')
    print('CDN_REFERENCE_READY',key,flush=True);return dest


def register(key):
    out=WORK/key;target=fetch(key)
    record=json.loads((out/'native-mip-recovery.json').read_text('utf-8'))
    level=next(l for l in record['levels'] if l['mip']==0);source=out/level['file']
    a=np.array(Image.open(source).convert('L'));b=np.array(Image.open(target).convert('L'))
    assert a is not None and b is not None
    scale=2048/max(a.shape);aa=cv2.resize(a,None,fx=scale,fy=scale);bb=cv2.resize(b,None,fx=scale,fy=scale)
    sift=cv2.SIFT_create(nfeatures=16000);ka,da=sift.detectAndCompute(aa,None);kb,db=sift.detectAndCompute(bb,None)
    raw=cv2.BFMatcher().knnMatch(da,db,k=2);good=[x for pair in raw if len(pair)==2 for x,y in [pair] if x.distance<.7*y.distance]
    if len(good)<20:raise ValueError('Insufficient independent image features')
    p=np.float32([ka[m.queryIdx].pt for m in good]);q=np.float32([kb[m.trainIdx].pt for m in good])
    matrix,mask=cv2.estimateAffinePartial2D(p,q,method=cv2.RANSAC,ransacReprojThreshold=1.5,maxIters=10000,confidence=.999)
    if matrix is None:raise ValueError('Image similarity registration failed')
    selected=mask.ravel().astype(bool);error=np.linalg.norm(p@matrix[:,:2].T+matrix[:,2]-q,axis=1)[selected]/scale
    full=matrix.copy();full[:,2]/=scale
    size=a.shape[1]
    candidates={0:np.array([[1,0,0],[0,1,0]],float),90:np.array([[0,-1,size-1],[1,0,0]],float),
                180:np.array([[-1,0,size-1],[0,-1,size-1]],float),270:np.array([[0,1,0],[-1,0,size-1]],float)}
    angle,canonical=min(candidates.items(),key=lambda pair:np.linalg.norm(full[:,:2]-pair[1][:,:2]))
    canonical_errors=np.linalg.norm((p/scale)@canonical[:,:2].T+canonical[:,2]-q/scale,axis=1)[selected]
    spread=np.ptp(p[selected]/scale,axis=0)
    safe=bool(selected.sum()>200 and np.max(np.abs(full[:,:2]-canonical[:,:2]))<.001
              and np.max(np.abs(full[:,2]-canonical[:,2]))<2 and np.quantile(canonical_errors,.95)<3
              and np.min(spread)>size*.4)
    result=dict(mapId=key,sourceFile=source.name,targetFile=target.name,
        method='SIFT ratio .70; similarity RANSAC at 2048 pixels',nativeSourceSize=list(a.shape[::-1]),targetSize=list(b.shape[::-1]),
        tentativeMatches=len(good),inliers=int(selected.sum()),sourcePixelToAppPixel=full.tolist(),
        medianResidualPixels=float(np.median(error)),p95ResidualPixels=float(np.quantile(error,.95)),maxResidualPixels=float(error.max()),
        sourceSha256=hashlib.sha256(source.read_bytes()).hexdigest(),targetSha256=hashlib.sha256(target.read_bytes()).hexdigest(),
        clockwisePixelRotationDegrees=angle,exactPixelPermutation=canonical.tolist(),
        inlierSourceSpanPixels=spread.tolist(),canonicalP95ResidualPixels=float(np.quantile(canonical_errors,.95)),
        nativePixelsCanReplaceAfterLosslessRightAngleRotation=safe,
        nativePixelsCanReplaceWithoutReprojection=bool(selected.sum()>200 and np.max(np.abs(full[:,:2]-np.eye(2)))<.001 and np.max(np.abs(full[:,2]))<2))
    (out/'pixel-registration.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print('PIXEL_REGISTRATION',json.dumps(result,ensure_ascii=False),flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--map',choices=LAYERS,required=True);p.add_argument('--fetch-only',action='store_true');args=p.parse_args()
    if args.fetch_only:fetch(args.map)
    else:register(args.map)
