"""Independent cropped Skyport height QA; no baker/rasterizer import.

Checks raw CDLOD interpolation over every emitted terrain node, full tile schema,
highest original PC render buffers, 3D rays, and true sources of extreme layer cells.
"""
import collections
from functools import lru_cache
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import re
import sys
import time

sys.dont_write_bytecode=True
import numpy as np
from scipy.interpolate import RegularGridInterpolator
from pc_audit_json_stream import records

ROOT=Path(__file__).resolve().parents[1]
RESOURCE=ROOT/'resources/pc-1.101.37119.18'
SOURCE=RESOURCE/'maps/skyline/height-source-data'
SUPPLEMENT=RESOURCE/'maps/skyline/blueprint-supplement/source-data'
PACK=ROOT/'public/maps/skyport-surfaces-v1'
OUTPUT=RESOURCE/'map-basemaps-20261112/skyport/surface-validation.json'
spec=importlib.util.spec_from_file_location('independent_incremental_qa',ROOT/'scripts/audit-blueprint-surface-update.py')
shared=importlib.util.module_from_spec(spec);spec.loader.exec_module(shared)
qa=shared.qa
def load(p):return json.loads(p.read_text('utf-8'))
def check(ok,message):
    if not ok:raise AssertionError(message)
def digest(p):
    with p.open('rb')as f:return hashlib.file_digest(f,'sha256').hexdigest()
def identity(item):
    matrix=np.round(np.asarray(item['matrix_blender'],dtype='<f8'),5);matrix[matrix==0]=0
    return hashlib.sha256(item['mesh_id'].encode()+matrix.tobytes()).digest()
def eligible(item):
    return item['render_role']=='source_geometry'and not shared.EXCLUDED.search(item['asset'])
def candidate(item):
    return bool(re.search(r'building|bridge|warehouse|factory|house|roof|/GeneBatch/',item['asset'],re.I))and not re.search(
        r'/Props/|_Props_|/Rocks/|branding|door|/Ground/|/Far/|roadsurface|cordon|crashproof|electricbox|rockwall|pipeline|pipe_|stair|handrail|railing',item['asset'],re.I)

def main():
    started=time.monotonic()
    m=load(PACK/'manifest.json')
    check(m['mapId']=='skyport'and m['version']==2 and m['sourcePlatform']=='pc','Wrong height dataset identity')
    check(m['partialTerrainCoverage']is True and m['compatibleGameDataPlatforms']==['pc']
        and m['mobileGeometryParity']=='not-independently-verified','Missing partial/PC-only disclosure')
    check('仅覆盖原生地形有效范围'in m['sourceNote'],'Missing coverage warning')
    # Independent original MapInfo values, not projection fields copied from the bake.
    native=load(RESOURCE/'air-vehicle-service-audit/MapInfoConfig_Dday_Breakthrough.json')['exports'][0]['values']
    center=np.asarray(native['WorldCenter'][:2],float)/100
    extent=np.asarray(native['WorldExtent'][:2],float)/50
    plane=np.eye(2)
    full_origin=np.array([center[0]-extent[0]/2,-center[1]+extent[1]/2])
    scale=extent[0]/256
    check(scale==7.8125 and np.array_equal(plane,m['worldToMapPlaneFromBlender']),'Wrong P0 registration')
    check(np.array_equal(np.ceil(extent).astype(int),m['fullMapGridShape']),'Wrong full grid')
    check(np.allclose(full_origin,m['fullSamplingOriginAlignedMeters'],atol=1e-9,rtol=0),'Wrong full origin')
    with np.load(SOURCE/'terrain-heightfield.npz',allow_pickle=False)as raw:
        xs,ys=raw['x_m'].astype(float),raw['y_ue_m'].astype(float)
        terrain=raw['height_m'].astype(float);component=raw['matrix_blender'].astype(float)
        source_coverage=raw['coverage']
    check(np.array_equal(component,np.eye(4))and np.all(np.diff(xs)==1)and np.all(np.diff(ys)==1),'Unexpected raw CDLOD transform/lattice')
    full_x=full_origin[0]+np.arange(2001);full_y_ue=-(full_origin[1]-np.arange(2001))
    valid_cols=np.flatnonzero((full_x>=xs[0])&(full_x<xs[-1]))
    valid_rows=np.flatnonzero((full_y_ue>=ys[0])&(full_y_ue<ys[-1]))
    check(np.all(np.diff(valid_cols)==1)and np.all(np.diff(valid_rows)==1),'Terrain support is not one contiguous window')
    window=dict(left=int(valid_cols.min()),right=int(valid_cols.max()),top=int(valid_rows.min()),bottom=int(valid_rows.max()))
    check(window==dict(left=26,right=2000,top=0,bottom=1634),'Independent source support window differs from agreed crop')
    check(window==m['sourceSampleWindowGrid'],'Manifest crop is not maximal strict original bilinear support')
    expected_origin=full_origin+[window['left'],-window['top']]
    cols,rows=window['right']-window['left'],window['bottom']-window['top']
    check([cols,rows]==[m['columns'],m['rows']]==[1974,1634],'Cropped dimensions stretched or padded')
    check(np.allclose(expected_origin,m['samplingOriginAlignedMeters'],atol=1e-9,rtol=0),'Cropped origin mismatch')
    expected_bounds=dict(west=window['left']/scale,east=window['right']/scale,north=-window['top']/scale,south=-window['bottom']/scale)
    check(expected_bounds==m['mapBounds']and m['fullMapBounds']==dict(west=0,east=256,north=0,south=-256),'Crop map bounds mismatch')
    check(m['metersPerMapUnit']==scale and m['stepMeters']==1,'Crop changed map scale')
    source_hashes={key:digest(SOURCE/name)for key,name in [('assembly','assembly-manifest.json'),('meshes','mesh-manifest.json'),('terrain','terrain-heightfield.npz')]}
    for key,value in source_hashes.items():check(value==m['sourceHashes'][key],'Base source SHA mismatch: '+key)
    supp_hashes=dict(assembly=digest(SUPPLEMENT/'assembly-manifest.json'),meshes=digest(SUPPLEMENT/'mesh-manifest.json'))
    check(len(m['sourceHashes']['supplements'])==1 and all(m['sourceHashes']['supplements'][0][k]==v for k,v in supp_hashes.items()),'Supplement SHA mismatch')
    tiles=qa.TileSet(PACK,m);integrity=tiles.audit()
    check(integrity['tiles']==806,'Cropped pack tile count mismatch')
    print('SKYPORT_TILE_QA',integrity['tiles'],'pass',flush=True)
    interpolation=RegularGridInterpolator((ys,xs),terrain,method='linear',bounds_error=True)
    max_error=0.;checked_nodes=0;coverage_all=True
    xx=expected_origin[0]+np.arange(cols+1)
    for start in range(0,rows+1,64):
        yy=expected_origin[1]-np.arange(start,min(rows+1,start+64))
        world_x,world_y=np.meshgrid(xx,yy)
        reference=interpolation(np.c_[-world_y.ravel(),world_x.ravel()]).reshape(world_x.shape)
        residual=np.abs(reference-tiles.ground[start:start+len(yy)])
        max_error=max(max_error,float(residual.max()));checked_nodes+=residual.size
        xi=np.floor(world_x-xs[0]).astype(int);yi=np.floor(-world_y-ys[0]).astype(int)
        coverage_all=coverage_all and bool(np.all(source_coverage[yi,xi])and np.all(source_coverage[yi+1,xi])
            and np.all(source_coverage[yi,xi+1])and np.all(source_coverage[yi+1,xi+1]))
    check(max_error<=.0001 and coverage_all,'Original CDLOD interpolation or four-neighbor coverage failed')
    print('SKYPORT_TERRAIN_QA',checked_nodes,max_error,'pass',flush=True)
    # Find distinct very-high-layer cells before source enumeration.
    high=[]
    for (x,y),(w,h,offsets,heights)in tiles.tiles.items():
        counts=np.diff(offsets).astype(int)
        for cell in np.flatnonzero(counts>=m['statistics']['maxLayersAtCell']-1):
            high.append((int(counts[cell]),y*64+int(cell//w),x*64+int(cell%w)))
    high.sort(reverse=True)
    extremes=[]
    for value in high:
        if all(abs(value[1]-v[1])+abs(value[2]-v[2])>=5 for v in extremes):extremes.append(value)
        if len(extremes)>=2:break
    if len(extremes)<2:
        for value in high:
            if value not in extremes:extremes.append(value)
            if len(extremes)>=2:break
    check(extremes,'No extreme multi-layer cell found')
    directories=[SOURCE,SUPPLEMENT];mesh_maps=[];selected=[];source_count=0;chosen_count=0;skipped=collections.Counter();seen=set()
    extreme_sources={k:[]for k in range(len(extremes))}
    for source_index,directory in enumerate(directories):
        meshes=load(directory/'mesh-manifest.json');check(not meshes['failures'],'Incomplete highest meshes')
        mesh_maps.append({v['id']:v for v in meshes['meshes']})
        for item in records(directory/'assembly-manifest.json','instances'):
            source_count+=1
            if item['render_role']!='source_geometry':skipped['hidden_reference']+=1;continue
            if shared.EXCLUDED.search(item['asset']):skipped['vegetation_thin_or_decorative_asset']+=1;continue
            low,high_bound=np.asarray(item['world_bounds'])
            if high_bound[0]<expected_origin[0]or low[0]>expected_origin[0]+cols or high_bound[1]<expected_origin[1]-rows or low[1]>expected_origin[1]:
                skipped['outside_basemap']+=1;continue
            token=identity(item)
            if token in seen:skipped['same_asset_same_transform']+=1;continue
            seen.add(token);chosen_count+=1
            if candidate(item):selected.append((source_index,item))
            for k,(_,row,col)in enumerate(extremes):
                px,py=expected_origin[0]+col+.5,expected_origin[1]-row-.5
                if low[0]-1e-5<=px<=high_bound[0]+1e-5 and low[1]-1e-5<=py<=high_bound[1]+1e-5:extreme_sources[k].append((source_index,item))
    check(source_count==m['statistics']['sourceInstances']and chosen_count==m['statistics']['sampledInstances'],'Source selection count mismatch')
    check(dict(skipped)==m['statistics']['skipped'],'Source visibility/filter/crop/dedup statistics mismatch')
    geometry_checks={}
    @lru_cache(maxsize=12)
    def triangles(source_index,mesh_id,item_id):
        directory=directories[source_index];mesh=mesh_maps[source_index][mesh_id]
        item=next(i for s,i in selected if s==source_index and i['id']==item_id)
        return qa.world_triangles(directory,mesh,item,plane)
    def source_check(source_index,item):
        key=(source_index,item['mesh_id'])
        if key not in geometry_checks:geometry_checks[key]=shared.source_buffer_check(directories[source_index],mesh_maps[source_index][item['mesh_id']])
    rng=np.random.default_rng(20261113)
    samples=[];attempts=[]
    for source_index,target in [(0,25),(1,15)]:
        candidates=[p for p in selected if p[0]==source_index]
        rng.shuffle(candidates)
        candidates.sort(key=lambda pair:0 if re.search(r'GeneBatch|warehouse|bridge|factory|roof',pair[1]['asset'],re.I)else 1)
        used_mesh=set();tested=0
        for _,item in candidates:
            if tested>=target:break
            if item['mesh_id']in used_mesh:continue
            tri,total,up,vertices=triangles(source_index,item['mesh_id'],item['id'])
            if not len(tri):continue
            edge_a,edge_b=tri[:,1,:2]-tri[:,0,:2],tri[:,2,:2]-tri[:,0,:2]
            areas=np.abs(edge_a[:,0]*edge_b[:,1]-edge_a[:,1]*edge_b[:,0])*.5
            indices=np.argsort(areas)[::-1][:250];hits_added=0;used_cells=set()
            for face in indices:
                if areas[face]<.2:continue
                c=tri[face].mean(axis=0);col=math.floor(c[0]-expected_origin[0]);row=math.floor(expected_origin[1]-c[1])
                if not(0<=row<rows and 0<=col<cols)or(row,col)in used_cells:continue
                px,py=expected_origin[0]+col+.5,expected_origin[1]-row-.5
                hits=qa.vertical_intersections(tri,px,py);ground=float(tiles.ground[row:row+2,col:col+2].mean())
                hits=hits[np.abs(hits-ground)>=.15]
                if not len(hits):continue
                baked=tiles.surface_heights(row,col)
                errors=np.array([np.min(np.abs(baked-z))if baked.size else float('inf')for z in hits])
                check(np.all(errors<=.125001),'Independent source building ray not represented within contract: '+item['id'])
                source_check(source_index,item)
                samples.append(dict(source='base'if source_index==0 else'supplement',instanceId=item['id'],asset=item['asset'],
                    row=int(row),col=int(col),mapLatLng=[m['mapBounds']['north']-(row+.5)/scale,m['mapBounds']['west']+(col+.5)/scale],
                    sourceHeightsMeters=hits.tolist(),bakedHeightsMeters=baked.tolist(),errorsMeters=errors.tolist()))
                used_cells.add((row,col));hits_added+=1
                if hits_added>=3:break
            if hits_added:tested+=1;used_mesh.add(item['mesh_id'])
            else:attempts.append(dict(sourceIndex=source_index,instanceId=item['id'],reason='no eligible 1m source ray; not invented'))
        check(tested>=min(10,target),'Too few actual source structures yielded ray samples')
    print('SKYPORT_BUILDING_RAYS',len(samples),'pass',flush=True)
    extreme_report=[]
    for k,(layers,row,col)in enumerate(extremes):
        px,py=expected_origin[0]+col+.5,expected_origin[1]-row-.5
        ground=float(tiles.ground[row:row+2,col:col+2].mean());all_hits=[];contributors=[]
        for source_index,item in extreme_sources[k]:
            directory=directories[source_index];mesh=mesh_maps[source_index][item['mesh_id']]
            tri,total,up,vertices=qa.world_triangles(directory,mesh,item,plane)
            hits=qa.vertical_intersections(tri,px,py);hits=hits[np.abs(hits-ground)>=.15]
            if not len(hits):continue
            source_check(source_index,item);all_hits.extend(map(float,hits))
            flags=bool(re.search(r'fog|shadowvolume|occluder|physics|collision|imposter|/hlod/|/mergedassets/',item['asset'],re.I))
            check(not flags,'Extreme layer cell has a suspicious nonphysical/proxy source requiring review: '+item['asset'])
            contributors.append(dict(source='base'if source_index==0 else'supplement',instanceId=item['id'],
                asset=item['asset'],sourcePackage=item['package'],sourceComponent=item['component'],
                sourceWorldMatrixBlender=item['matrix_blender'],sourceWorldBounds=item['world_bounds'],
                sceneGroup=item['scene_group'],renderRole=item['render_role'],sourceHeightsMeters=hits.tolist()))
        check(all_hits,'Extreme cell has no eligible original source')
        baked=tiles.surface_heights(row,col);true=np.asarray(all_hits)
        baked_to_source=np.array([np.abs(true-z).min()for z in baked])
        source_to_baked=np.array([np.abs(baked-z).min()for z in true])
        check(len(baked)==layers and np.all(baked_to_source<=.125001)and np.all(source_to_baked<=.125001),'Extreme surface cell does not match true independent sources')
        extreme_report.append(dict(row=int(row),col=int(col),bakedLayers=int(layers),possibleBBoxOwners=len(extreme_sources[k]),
            actualSourceInstances=len(contributors),contributors=contributors,bakedHeightsMeters=baked.tolist(),
            bakedToRealSourceMaxMeters=float(baked_to_source.max()),sourceToBakedMaxMeters=float(source_to_baked.max()),
            noNameBasedProxyVolumeFlag=True,numericalSourceSurfaceMatch=True,
            limitation='Original static render faces verified, not collision/material-opacity or runtime state certification'))
    report=dict(mapId='skyport',date='2026-11-12',status='pass',generatorImported=False,rasterizerImported=False,
        originalSourceAndApplicationModified=False,dataset=str(PACK),manifestSha256=digest(PACK/'manifest.json'),
        sourceHashesVerified=source_hashes,supplementHashesVerified=supp_hashes,
        registration=dict(nativeMapInfo='Dday_Breakthrough',artWorld='Skyline',P0VerifiedBySevenOriginalObjectives=True,
            exactScaleMetersPerMapUnit=scale,independentlyDerivedWindow=window,fullOriginMeters=full_origin.tolist(),
            croppedOriginMeters=expected_origin.tolist(),croppedMapBounds=expected_bounds,originalCDLODCoverageAll=True,
            noPaddingNoZeroFillNoExtrapolation=True),
        tileIntegrity=integrity,terrainIndependentComparison=dict(method='SciPy RegularGridInterpolator over original raw 1m CDLOD; every emitted node',
            nodesChecked=int(checked_nodes),maximumErrorMeters=max_error,allFourSourceNeighborsCovered=coverage_all),
        sourceSelection=dict(sourceInstances=source_count,sampledInstances=chosen_count,skipped=dict(skipped)),
        highestOriginalBufferChecks=list(geometry_checks.values()),buildingIndependentRays=samples,
        extremeMultilayerCells=extreme_report,unsuccessfulCandidates=attempts,
        caveats=['Data only covers the registered original terrain crop; outside stays height-unavailable and horizontal-only.',
            'Source render surfaces are not collision, walkability, line-of-sight or live destruction state.',
            'Skyline art reuse by Dday does not establish simultaneous activation of every static actor or event.',
            'PC static geometry is not independently verified against Android.'],
        elapsedSeconds=round(time.monotonic()-started,3))
    OUTPUT.parent.mkdir(parents=True,exist_ok=True)
    OUTPUT.write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')
    print('SKYPORT_SURFACE_QA_DONE pass',str(OUTPUT),flush=True)
if __name__=='__main__':
    try:main()
    except Exception as error:
        OUTPUT.parent.mkdir(parents=True,exist_ok=True)
        OUTPUT.write_text(json.dumps(dict(mapId='skyport',status='fail',errorType=type(error).__name__,error=str(error),
            generatorImported=False,rasterizerImported=False,originalSourceAndApplicationModified=False),
            ensure_ascii=False,indent=2)+'\n','utf-8')
        raise

