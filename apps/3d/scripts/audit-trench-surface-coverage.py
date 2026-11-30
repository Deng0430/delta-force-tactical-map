"""Compare recovered height coverage around every A--E objective, without UI clicks."""
import base64
import gzip
import hashlib
import json
from pathlib import Path
import struct
import sys

sys.dont_write_bytecode=True
sys.stdout.reconfigure(encoding='utf-8')
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from PIL import Image

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'source/PC提取资源/堑壕战/建筑高度补充'


def load(version):
    directory=ROOT/f'public/maps/trench-surfaces-v{version}'
    manifest=json.loads((directory/'manifest.json').read_text('utf-8'))
    counts=np.zeros((1200,1200),np.int32)
    top=np.full((1200,1200),np.nan,np.float32)
    terrain=np.zeros((1201,1201),np.float32)
    for tile in manifest['tiles']:
        raw=gzip.decompress(base64.b64decode(json.loads((directory/tile['file']).read_text('utf-8'))['data']))
        assert hashlib.sha256(raw).hexdigest()==tile['rawSha256']
        magic,w,h,n,gn=struct.unpack_from('<4sHHII',raw)
        assert magic==b'MSF1' and gn==(h+1)*(w+1)
        ground=np.frombuffer(raw,'<f4',gn,16).reshape(h+1,w+1)
        offsets=np.frombuffer(raw,'<u4',w*h+1,16+gn*4)
        surfaces=np.frombuffer(raw,'<i4',n,16+(gn+w*h+1)*4)
        c=np.diff(offsets).reshape(h,w)
        t=np.full(h*w,np.nan,np.float32)
        present=c.ravel()>0
        t[present]=surfaces[offsets[:-1][present]]/100
        x,y=tile['x']*64,tile['y']*64
        counts[y:y+h,x:x+w]=c
        top[y:y+h,x:x+w]=t.reshape(h,w)
        terrain[y:y+h+1,x:x+w+1]=ground
    return manifest,counts,top,terrain


def main():
    old,old_count,old_top,ground=load(2)
    new,new_count,new_top,new_ground=load(4)
    assert np.array_equal(ground,new_ground),'Original terrain changed'
    assert np.all(new_count>=old_count),'Original model layers lost'
    assert np.all(new_top[old_count>0]>=old_top[old_count>0]-.001),'Original top surfaces lowered'
    delta=new_count-old_count
    restored=(old_count==0)&(new_count>0)
    xx,yy=np.meshgrid(np.arange(1200)+.5,np.arange(1200)+.5)
    objectives=json.loads((ROOT/'src/config/trenchPcWinnerData.json').read_text('utf-8'))['stages']
    stages=[]
    base=Image.open(ROOT/'source/PC提取资源/堑壕战/底图/堑壕战_PC原始底图_4096.png').convert('RGB')
    fig,axes=plt.subplots(5,3,figsize=(15,19),layout='constrained')
    for row,stage in enumerate(objectives):
        centers=np.asarray([[p['lng']*4.6875,-p['lat']*4.6875] for p in stage['objectives']])
        nearby=np.any(np.stack([(xx-x)**2+(yy-y)**2<=100**2 for x,y in centers]),axis=0)
        name='ABCDE'[row]
        result=dict(stage=name,objective_labels=[p['sourceLabel'] for p in stage['objectives']],scope='Within 100m of any objective marker in this stage',
                    old_cells_with_model=int(np.count_nonzero(nearby&(old_count>0))),
                    new_cells_with_model=int(np.count_nonzero(nearby&(new_count>0))),
                    recovered_model_cells=int(np.count_nonzero(nearby&restored)),
                    added_height_layers=int(delta[nearby].sum()),
                    changed_cells=int(np.count_nonzero(nearby&(delta>0))))
        stages.append(result)
        left,top=np.maximum(0,np.floor(centers.min(axis=0)-100)).astype(int)
        right,bottom=np.minimum(1200,np.ceil(centers.max(axis=0)+100)).astype(int)
        extent=(left,right,bottom,top)
        crop=np.asarray(base.crop((left*4096/1200,top*4096/1200,right*4096/1200,bottom*4096/1200)))
        masks=[old_count[top:bottom,left:right]>0,new_count[top:bottom,left:right]>0,delta[top:bottom,left:right]>0]
        for col,(ax,mask) in enumerate(zip(axes[row],masks)):
            ax.imshow(crop,extent=extent)
            overlay=np.zeros((*mask.shape,4),np.float32)
            overlay[mask]=[.1,1,.55,.6] if col!=0 else [.25,.8,1,.5]
            ax.imshow(overlay,extent=extent,interpolation='nearest')
            for (x,y),point in zip(centers,stage['objectives']):
                ax.scatter([x],[y],c='#ffdf66',s=22,edgecolors='black',linewidths=.5)
                ax.text(x+2,y-3,point['sourceLabel'],color='#ffdf66',fontsize=9,weight='bold')
            ax.set_title(f'{name} | '+['Before: model coverage','After: model coverage','Added surface cells'][col],fontsize=11)
            ax.set_xlim(left,right);ax.set_ylim(bottom,top);ax.set_aspect('equal');ax.set_axis_off()
    fig.suptitle('Trench PC source height audit | A--E | 100m around each objective\nColored cells show model height samples; yellow labels are objective markers, not roof test points.',fontsize=13)
    fig.savefig(OUT/'A-E高度覆盖对比.png',dpi=180)
    plt.close(fig)
    # Known interior roof locations, away from the roof edge / objective marker.
    samples=[]
    for label,x,y in [('C_lower_roof',1214.5,1094.5),('C_upper_roof',1220.5,1088.5)]:
        col,row=int(x-425),int(1635-y)
        samples.append(dict(label=label,world_xy_m=[x,y],lat=(y-1635)/4.6875,lng=(x-425)/4.6875,
                            old_top_m=None if np.isnan(old_top[row,col]) else float(old_top[row,col]),
                            new_top_m=float(new_top[row,col]),old_layers=int(old_count[row,col]),new_layers=int(new_count[row,col])))
    report=dict(map='trench',source_platform='PC',previous_dataset='trench-surfaces-v2',current_dataset='trench-surfaces-v4',
                terrain_unchanged=True,original_model_cells_preserved=True,original_top_heights_not_lowered=True,
                global_recovered_model_cells=int(restored.sum()),global_added_height_layers=int(delta.sum()),
                old_statistics=old['statistics'],new_statistics=new['statistics'],stages=stages,roof_samples=samples,
                coverage_note='Coverage counts include roofs, floors and other model surfaces; they are not building counts or proof of walkability.',
                remaining_scope='Initial intact source geometry; dynamic destruction, construction states and exact runtime collision are not reconstructed.')
    (OUT/'A-E高度覆盖核对.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:report[k] for k in ('global_recovered_model_cells','global_added_height_layers','stages','roof_samples')},ensure_ascii=False))


if __name__=='__main__':
    main()
