"""Independently check native rotated crops, encoded tile hashes and both apps."""
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

ROOT=Path(__file__).resolve().parents[1]
WORK=ROOT/'resources/pc-1.101.37119.18/map-basemaps-20261112'
OTHER=ROOT.parent/'map-tools'


def main():
    for key in ('ascent','flashpoint','stormeye'):
        folder=ROOT/'public/maps'/(key+'-pc-q80-v1');manifest=json.loads((folder/'manifest.json').read_text('utf-8'))
        native=json.loads((WORK/key/'native-mip-recovery.json').read_text('utf-8'))
        reference=json.loads((WORK/key/'pixel-registration.json').read_text('utf-8'))
        angle=reference['clockwisePixelRotationDegrees'];images={}
        for level in native['levels']:
            im=Image.open(WORK/key/level['file']).convert('RGB')
            if angle:im=im.transpose({90:Image.Transpose.ROTATE_270,180:Image.Transpose.ROTATE_180,270:Image.Transpose.ROTATE_90}[angle])
            images[4-level['mip']]=im
        assert manifest['compression']['quality']==80 and manifest['compression']['resampled'] is False
        errors=[];lossless=lossy=0
        for tile in manifest['tiles']:
            file=folder/tile['file'];data=file.read_bytes();assert len(data)==tile['bytes'] and hashlib.sha256(data).hexdigest()==tile['sha256']
            z,x,y=map(int,file.stem.split('_'));expected=images[z].crop((x*256,y*256,(x+1)*256,(y+1)*256))
            assert hashlib.sha256(expected.tobytes()).hexdigest()==tile['sourceRgbSha256']
            actual=Image.open(file).convert('RGB');assert actual.size==(256,256)
            assert hashlib.sha256(actual.tobytes()).hexdigest()==tile['rgbSha256']
            if tile['encoding']=='lossless':assert actual.tobytes()==expected.tobytes();lossless+=1
            else:
                lossy+=1;mse=float(np.mean((np.asarray(actual,dtype=float)-np.asarray(expected,dtype=float))**2))
                if mse:errors.append(float(10*np.log10(255**2/mse)))
            other=OTHER/'public/maps'/(key+'-pc-q80-v1')/file.name
            assert other.is_file() and hashlib.sha256(other.read_bytes()).hexdigest()==tile['sha256']
        # Produce a compact full-map note preview from native pixels, not CDN JPG.
        preview=WORK/key/'oriented-native-4096.webp';images[4].save(preview,format='WEBP',quality=80,method=6)
        result=dict(mapId=key,tilesChecked=len(manifest['tiles']),nativeCropsVerified=True,sourcePixelsResampled=False,
            clockwisePixelRotationDegrees=angle,bothApplicationCopiesVerified=True,losslessTiles=lossless,q80Tiles=lossy,
            minimumLossyPsnrDb=min(errors,default=None),medianLossyPsnrDb=float(np.median(errors)) if errors else None,
            bytes=sum(t['bytes'] for t in manifest['tiles']),preview=preview.name)
        (WORK/key/'basemap-validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
        print('BASEMAP_VALIDATED',json.dumps(result,ensure_ascii=False),flush=True)


if __name__=='__main__':main()
