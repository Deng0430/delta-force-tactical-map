"""Audit Ember tile integrity, original terrain interpolation and source roof rays."""
import base64
from functools import lru_cache
import gzip
import hashlib
import json
import math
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
OUT=ROOT/'source/手游提取资源/烬区/高度数据'
SOURCE=OUT/'source-data'
PACK=ROOT/'public/maps/ember-surfaces-v1'


def read_json(path):
    return json.loads(path.read_text('utf-8'))


def main():
    manifest=read_json(PACK/'manifest.json')
    rows,cols=manifest['rows'],manifest['columns']
    ox,oy=manifest['worldOriginBlenderMeters']
    counts=np.zeros((rows,cols),np.int32)
    tops=np.full((rows,cols),np.nan,np.float64)
    ground=np.full((rows+1,cols+1),np.nan,np.float64)
    raw_tiles={}
    for tile in manifest['tiles']:
        body=(PACK/tile['file']).read_bytes()
        packed=base64.b64decode(json.loads(body)['data'])
        raw=gzip.decompress(packed)
        assert len(body)==tile['bytes'] and len(raw)==tile['rawBytes']
        assert hashlib.sha256(raw).hexdigest()==tile['rawSha256']
        magic,w,h,n,gn=struct.unpack_from('<4sHHII',raw)
        assert magic==b'MSF1' and gn==(w+1)*(h+1)
        terrain=np.frombuffer(raw,'<f4',gn,16).reshape(h+1,w+1)
        offsets=np.frombuffer(raw,'<u4',w*h+1,16+gn*4)
        z=np.frombuffer(raw,'<i4',n,16+(gn+w*h+1)*4)
        assert offsets[0]==0 and offsets[-1]==n and np.all(offsets[1:]>=offsets[:-1])
        count=np.diff(offsets).reshape(h,w)
        top=np.full(h*w,np.nan)
        present=count.ravel()>0
        top[present]=z[offsets[:-1][present]]/100
        x,y=tile['x']*64,tile['y']*64
        previous=ground[y:y+h+1,x:x+w+1]
        assert np.all(previous[np.isfinite(previous)]==terrain[np.isfinite(previous)])
        ground[y:y+h+1,x:x+w+1]=terrain
        counts[y:y+h,x:x+w]=count
        tops[y:y+h,x:x+w]=top.reshape(h,w)
        raw_tiles[tile['x'],tile['y']]=(w,h,offsets,z)
    assert np.count_nonzero(counts)==manifest['statistics']['cellsWithModelSurfaces']
    assert counts.sum()==manifest['statistics']['modelSurfaceSamples']
    with np.load(SOURCE/'terrain-heightfield.npz',allow_pickle=False) as data:
        height=data['height_m'].astype(np.float64)
        xx=ox+np.arange(cols+1)-data['x_m'][0]
        yy=-oy+np.arange(rows+1)-data['y_ue_m'][0]
        xi,yi=np.floor(xx).astype(int),np.floor(yy).astype(int)
        fx,fy=xx-xi,yy-yi
        # Independent two-step interpolation along each original source axis.
        along_x=height[:,xi]*(1-fx)+height[:,xi+1]*fx
        expected=along_x[yi]*(1-fy[:,None])+along_x[yi+1]*fy[:,None]
    max_ground_error=float(np.max(np.abs(ground-expected)))
    assert max_ground_error<.00001
    model_library={mesh['id']:mesh for mesh in read_json(SOURCE/'mesh-manifest.json')['meshes']}
    instances=read_json(SOURCE/'assembly-manifest.json')['instances']

    @lru_cache(maxsize=230)
    def world(item_id):
        item=next(item for item in instances if item['id']==item_id)
        with np.load(SOURCE/model_library[item['mesh_id']]['geometry'],allow_pickle=False) as data:
            matrix=np.asarray(item['matrix_blender'])
            v=data['vertices'].astype(np.float64)@matrix[:3,:3].T+matrix[:3,3]
            f=data['faces']
        a,b,c=v[f[:,0]],v[f[:,1]],v[f[:,2]]
        normal=np.cross(b-a,c-a)
        slope=np.sign(np.linalg.det(matrix[:3,:3]))*normal[:,2]/np.maximum(1e-20,np.linalg.norm(normal,axis=1))
        return a,b,c,slope

    def rays(item,x,y):
        a,b,c,slope=world(item['id'])
        den=(b[:,1]-c[:,1])*(a[:,0]-c[:,0])+(c[:,0]-b[:,0])*(a[:,1]-c[:,1])
        good=np.abs(den)>1e-10
        wa=np.zeros(len(a));wb=np.zeros(len(a))
        wa[good]=((b[:,1]-c[:,1])*(x-c[:,0])+(c[:,0]-b[:,0])*(y-c[:,1]))[good]/den[good]
        wb[good]=((c[:,1]-a[:,1])*(x-c[:,0])+(a[:,0]-c[:,0])*(y-c[:,1]))[good]/den[good]
        wc=1-wa-wb
        good&=(wa>=-1e-7)&(wb>=-1e-7)&(wc>=-1e-7)&(slope>=math.cos(math.radians(70)))
        z=wa*a[:,2]+wb*b[:,2]+wc*c[:,2]
        return [(int(face),float(z[face])) for face in np.flatnonzero(good)]

    stages=read_json(ROOT/'src/config/emberClientRegions.json')['stages']
    buildings=[item for item in instances if item.get('category') in ('named_building','merged_building')]
    grid_x,grid_y=np.meshgrid(np.arange(cols)+.5,np.arange(rows)+.5)
    base=Image.open(ROOT/'source/手游提取资源/烬区/战术底图/完整底图/烬区_4096x4096_原始像素.png').convert('RGB')
    objective_count=sum(len(stage['captureAreas']) for stage in stages)
    fig,axes=plt.subplots(objective_count,2,figsize=(11,objective_count*4),layout='constrained')
    objectives=[]
    samples=[]
    for row,(stage,label,polygon) in enumerate((stage,label,polygon) for stage in stages for label,polygon in stage['captureAreas'].items()):
        center=np.asarray(polygon).mean(axis=0)
        gx,gy=center[1]*4.6875,-center[0]*4.6875
        wx,wy=ox+gx,oy-gy
        nearby=(grid_x-gx)**2+(grid_y-gy)**2<=100**2
        control=None
        ordered=sorted(buildings,key=lambda item: np.linalg.norm(np.asarray(item['world_bounds']).mean(axis=0)[:2]-[wx,wy]))
        for item in ordered[:12]:
            a,b,c,slope=world(item['id'])
            area=np.abs(np.cross(b-a,c-a)[:,2])*.5
            centers=(a+b+c)/3
            faces=np.flatnonzero((slope>.5)&(area>2))
            faces=sorted(faces,key=lambda f:(-centers[f,2],-area[f]))
            for face in faces:
                col=int(math.floor(centers[face,0]-ox)); rr=int(math.floor(oy-centers[face,1]))
                if not 0<=col<cols or not 0<=rr<rows:
                    continue
                x,y=ox+col+.5,oy-rr-.5
                z=rays(item,x,y)
                if not z:
                    continue
                top_face,roof=max(z,key=lambda hit:hit[1])
                g=float(ground[rr:rr+2,col:col+2].mean())
                if roof<g+2 or abs(tops[rr,col]-roof)>.0051:
                    continue
                w,h,offsets,levels=raw_tiles[col//64,rr//64]
                at=(rr%64)*w+col%64
                control=dict(objective=label,world_xy_m=[x,y],lat=(y-oy)/4.6875,lng=(x-ox)/4.6875,
                             world_roof_height_m=roof,stored_roof_height_m=float(tops[rr,col]),
                             terrain_height_m=g,candidate_heights_m=(levels[offsets[at]:offsets[at+1]]/100).tolist(),
                             source_instance=item['id'],source_mesh=item['mesh_id'],source_asset=item['asset'],source_face=top_face)
                break
            if control:
                break
        assert control is not None,'No independently verifiable roof around '+label
        samples.append(control)
        objectives.append(dict(stage=stage['id'],objective=label,scope='100m around capture polygon mean',
                               model_cells=int(np.count_nonzero(nearby&(counts>0))),
                               height_layers=int(counts[nearby].sum()),max_layers=int(counts[nearby].max()),
                               roof_control_point=control))
        left,top=np.maximum(0,np.floor([gx-85,gy-85])).astype(int)
        right,bottom=np.minimum([cols,rows],np.ceil([gx+85,gy+85])).astype(int)
        extent=(left,right,bottom,top)
        crop=np.asarray(base.crop((left*4096/cols,top*4096/rows,right*4096/cols,bottom*4096/rows)))
        short=label.replace('据点','')
        for column,ax in enumerate(axes[row]):
            ax.imshow(crop,extent=extent)
            if column==1:
                mask=counts[top:bottom,left:right]>0
                overlay=np.zeros((*mask.shape,4),np.float32);overlay[mask]=[.1,1,.55,.5]
                ax.imshow(overlay,extent=extent,interpolation='nearest')
                ax.scatter([control['world_xy_m'][0]-ox],[oy-control['world_xy_m'][1]],c='#ff77dd',s=55,marker='*',edgecolors='black',linewidths=.5)
            ax.scatter([gx],[gy],c='#ffdf66',s=25,edgecolors='black',linewidths=.5)
            ax.text(gx+2,gy-3,short,color='#ffdf66',weight='bold')
            ax.set_title(short+(' | source basemap' if column==0 else ' | sampled model surfaces / roof check'))
            ax.set_xlim(left,right);ax.set_ylim(bottom,top);ax.set_axis_off()
    fig.suptitle('Ember mobile-source height coverage | A, B1/B2, C1/C2\nGreen: model sample cells; yellow: capture-area centre; magenta: independent source-triangle roof check.',fontsize=12)
    fig.savefig(OUT/'烬区各据点高度覆盖核对.png',dpi=160)
    plt.close(fig)
    report=dict(map='ember',dataset='ember-surfaces-v1',source_platform='mobile',pc_geometry_parity='user-confirmed',
                validated_tiles=len(manifest['tiles']),ground_lattice_max_error_m=max_ground_error,
                source_terrain_bilinear_interpolation_verified=True,source_roof_intersections_verified=True,
                height_quantization_m=.01,statistics=manifest['statistics'],objectives=objectives,roof_samples=samples,
                scope='Actual recovered near geometry; initial state only. Candidate surfaces are not proof of walkability or line of sight.')
    (OUT/'高度数据核对.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({'tiles':len(manifest['tiles']),'max_source_terrain_error_m':max_ground_error,
                      'objectives':[{k:v for k,v in item.items() if k!='roof_control_point'} for item in objectives],
                      'roof_samples':[{k:v for k,v in item.items() if k not in ['source_asset','candidate_heights_m']} for item in samples]},ensure_ascii=False))


if __name__=='__main__':
    main()
