"""Independently audit incremental Blueprint height packs against their immutable v1.

Imports only a prior independent binary/3D-ray QA helper, never the generator or
rasterizer. Does not rebuild old cleaned highest-LOD caches or modify app data.
"""
import argparse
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

sys.dont_write_bytecode = True
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
RESOURCE = ROOT/'resources/pc-1.101.37119.18'
SPEC = importlib.util.spec_from_file_location('independent_surface_qa',
    ROOT/'scripts/audit-three-surface-heights-independent.py')
qa = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(qa)
MAPS = {'ascent':'ascension','flashpoint':'threshold','stormeye':'navalbattle-height'}
EXCLUDED = re.compile(r'/foliage/|/vegetation/|/plants/|/trees?/|/decal|/vfx/|/effects/|/sky/|'
    r'/fog/|/fog_hd/|/window/|/fence/|/environment/vehicle/|grass|bush|tree_|'
    r'cable|powerline|antenna|windblade|turbineblade|signboard|streetlight|lamp_', re.I)
OLD_TOLERANCE_CM = 13  # .12 merge + two already-quantized endpoint values, each .005m.
RAY_TOLERANCE_M = .125001  # exact source face -> one quantized new height.

def load(path):
    return json.loads(path.read_text('utf-8'))

def check(value, message):
    if not value:
        raise AssertionError(message)

def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()

def metric_summary(values):
    return qa.describe(values)

def eligibility(item):
    return item['render_role']=='source_geometry' and not EXCLUDED.search(item['asset'])

def tile_keys(bounds, plane, origin, m):
    low,high=np.asarray(bounds,dtype=float)
    corners=np.array([[x,y]for x in (low[0],high[0])for y in (low[1],high[1])])@plane.T
    lo,hi=corners.min(axis=0),corners.max(axis=0)
    size=m['tileSize']
    left,right=math.floor((lo[0]-origin[0])/size),math.floor((hi[0]-origin[0])/size)
    top,bottom=math.floor((origin[1]-hi[1])/size),math.floor((origin[1]-lo[1])/size)
    return {(x,y)for y in range(max(0,top),min(math.ceil(m['rows']/size)-1,bottom)+1)
        for x in range(max(0,left),min(math.ceil(m['columns']/size)-1,right)+1)}

def source_buffer_check(source, mesh):
    buffer=mesh['buffer']
    check(buffer['vertex_count']==max(v['vertex_count']for v in mesh['all_validated_lods']),
        'Supplement not highest source LOD: '+mesh['asset'])
    candidates=[source/buffer['file'],source.parent/buffer['file'],source.parent.parent/buffer['file']]
    existing=[p.resolve()for p in candidates if p.is_file()]
    existing=list(dict.fromkeys(existing))
    check(existing,'Source raw buffer unavailable: '+buffer['file'])
    check(all(p.is_relative_to(RESOURCE)and digest(p)==buffer['sha256']for p in existing),
        'Recovered raw source copies disagree with expected SHA-256')
    raw_path=existing[0]
    check(raw_path.is_relative_to(RESOURCE),'Raw source outside resource workspace')
    check(digest(raw_path)==buffer['sha256'],'Raw render buffer SHA-256 changed')
    raw=raw_path.read_bytes()
    vertices=np.frombuffer(raw,'<f4',buffer['vertex_count']*3,buffer['vertex_offset']).reshape(-1,3).copy()
    vertices*=np.array([.01,-.01,.01],np.float32)
    faces=np.frombuffer(raw,'<u4'if buffer['index_stride']==4 else'<u2',
        buffer['triangle_count']*3,buffer['index_offset']).reshape(-1,3).astype(np.int32)
    with np.load(source/mesh['geometry'],allow_pickle=False)as data:
        check(np.array_equal(vertices,data['vertices']),'NPZ vertices differ from independently decoded original PC buffer')
        check(np.array_equal(faces,data['faces']),'NPZ triangle indices differ from original PC buffer')
    return dict(asset=mesh['asset'],geometry=mesh['geometry'],geometrySha256=digest(source/mesh['geometry']),
        sourceRaw=str(raw_path),verifiedIdenticalSourceCopies=[str(p)for p in existing],
        sourceRawSha256=buffer['sha256'],sourceVertices=len(vertices),
        sourceTriangles=len(faces),highestSourceLODVerified=True,verticesBitwiseEqual=True,facesBitwiseEqual=True)

def audit(map_id,base_folder,new_folder,supplements,required,target=15,require_exact=False):
    started=time.monotonic()
    old_m,new_m=load(base_folder/'manifest.json'),load(new_folder/'manifest.json')
    invariant=['format','version','tileEncoding','mapId','sourcePlatform','compatibleGameDataPlatforms',
        'mobileGeometryParity','sourceNote','columns','rows','tileSize','stepMeters','metersPerMapUnit',
        'mapBounds','worldToMapPlaneFromBlender','samplingOriginAlignedMeters','worldOriginBlenderMeters',
        'modelHeightQuantizationMeters','surfaceMergeToleranceMeters','terrainMergeToleranceMeters','maxSurfaceSlopeDegrees']
    for key in invariant:
        check(old_m[key]==new_m[key],'Dataset calibration/meaning changed: '+key)
    check(new_m['mapId']==map_id,'Wrong map dataset')
    update=new_m['incrementalUpdate']
    exact_anchors=require_exact or update.get('baseEncodedSampleValuesPreserved')is True
    old_tolerance_cm=0 if exact_anchors else OLD_TOLERANCE_CM
    if exact_anchors:
        check(update.get('baseEncodedSampleValuesPreserved')is True
            and update.get('oldEncodedSampleRetentionToleranceMeters')==0,
            'Final update must explicitly preserve every original encoded sample')
    check(update['baseManifestSha256']==digest(base_folder/'manifest.json'),'Wrong base manifest provenance')
    for key in ('assembly','meshes','terrain'):
        check(new_m['sourceHashes'][key]==old_m['sourceHashes'][key],'Old source provenance replaced: '+key)
    old_supp=old_m['sourceHashes']['supplements']
    check(new_m['sourceHashes']['supplements'][:len(old_supp)]==old_supp,'Old supplements provenance replaced')
    calibration=load(ROOT/'src/config/mapMetricCalibration.json')['maps'][map_id]
    plane,origin,extent=qa.registration(new_m,calibration)
    old,new=qa.TileSet(base_folder,old_m),qa.TileSet(new_folder,new_m)
    old_integrity,new_integrity=old.audit(),new.audit()
    check(np.array_equal(old.ground.view(np.uint32),new.ground.view(np.uint32)),
        'Any terrain sample bit changed between v1 and v2')
    print('PACK_INTEGRITY',map_id,'pass',flush=True)

    sources=[];items=[];bounds_checks=[];provenance=[];affected=set();seen=set()
    for source_index,source in enumerate(supplements):
        assembly_path,mesh_path=source/'assembly-manifest.json',source/'mesh-manifest.json'
        assembly,meshes=load(assembly_path),load(mesh_path)
        check(not assembly['failures']and not meshes['failures'],'Unresolved supplement extraction failure')
        check(assembly['source_platform'].lower()=='pc','Not PC source')
        check(assembly.get('mapId')==map_id and meshes.get('mapId')==map_id,'Supplement belongs to another map')
        by_id={v['id']:v for v in meshes['meshes']}
        check(len(by_id)==len(meshes['meshes']),'Duplicate mesh ids')
        sources.append((source,by_id))
        provenance.append(dict(assembly=digest(assembly_path),meshes=digest(mesh_path)))
        for item in assembly['instances']:
            if not eligibility(item):
                continue
            matrix=np.asarray(item['matrix_blender'],dtype=float)
            check(matrix.shape==(4,4)and np.isfinite(matrix).all()and abs(np.linalg.det(matrix[:3,:3]))>1e-10,
                'Invalid supplemental world matrix')
            identity=(item['asset'],tuple(np.round(matrix.ravel(),5)))
            if identity in seen:
                continue
            seen.add(identity)
            mesh=by_id[item['mesh_id']]
            check((source/mesh['geometry']).resolve().is_relative_to(source),'Unsafe NPZ geometry path')
            with np.load(source/mesh['geometry'],allow_pickle=False)as data:
                vertices=data['vertices'].astype(float)
            check(vertices.ndim==2 and vertices.shape[1]==3 and np.isfinite(vertices).all(),'Invalid supplement vertices')
            world=vertices@matrix[:3,:3].T+matrix[:3,3]
            actual_low,actual_high=world.min(axis=0),world.max(axis=0)
            declared_low,declared_high=np.asarray(item['world_bounds'],dtype=float)
            check(np.all(declared_low<=actual_low+1e-4)and np.all(declared_high>=actual_high-1e-4),
                'Declared world bounds omit actual mesh vertices: '+item['id'])
            keys=tile_keys(item['world_bounds'],plane,origin,new_m)
            affected.update(keys)
            bounds_checks.append(dict(instanceId=item['id'],asset=item['asset'],declaredBounds=item['world_bounds'],
                independentlyTransformedVertexBounds=[actual_low.tolist(),actual_high.tolist()],enclosesActualGeometry=True,
                tileCount=len(keys)))
            if keys:
                items.append((source_index,item))
    appended=new_m['sourceHashes']['supplements'][len(old_supp):]
    check(len(appended)==len(provenance),'Supplement provenance count mismatch')
    for actual,expected in zip(appended,provenance):
        check(actual['assembly']==expected['assembly']and actual['meshes']==expected['meshes'],
            'Supplement provenance mismatch')

    record_old={(t['x'],t['y']):t for t in old_m['tiles']}
    record_new={(t['x'],t['y']):t for t in new_m['tiles']}
    check(record_old.keys()==record_new.keys(),'Tile key set changed')
    shifts=[];changed_cells=changed_tiles=untouched_tiles=old_sample_count=0
    for key in record_old:
        ow,oh,oo,oz=old.tiles[key]
        nw,nh,no,nz=new.tiles[key]
        check((ow,oh)==(nw,nh),'Tile dimensions changed')
        actual_changed=record_old[key]['rawSha256']!=record_new[key]['rawSha256']
        changed_tiles+=actual_changed
        if key not in affected:
            check((base_folder/record_old[key]['file']).read_bytes()==(new_folder/record_new[key]['file']).read_bytes(),
                'Tile outside every supplemental bounding box changed')
            untouched_tiles+=1
        old_counts,new_counts=np.diff(oo).astype(np.int64),np.diff(no).astype(np.int64)
        check(np.all(new_counts>=old_counts),'Existing cell surface count decreased')
        old_sample_count+=len(oz)
        if not actual_changed:
            check(np.array_equal(oo,no)and np.array_equal(oz,nz),'Equal raw SHA but decoded contents differ')
            continue
        for cell in np.flatnonzero(old_counts|new_counts):
            before,after=oz[oo[cell]:oo[cell+1]],nz[no[cell]:no[cell+1]]
            changed_cells+=not np.array_equal(before,after)
            if not len(before):
                continue
            check(len(after)>0,'Existing layers lost')
            signed=after.astype(np.int64)[:,None]-before.astype(np.int64)[None,:]
            deltas=np.where(signed>=0,signed,np.iinfo(np.int32).max).min(axis=0)
            check(int(deltas.max())<=old_tolerance_cm,'Old encoded surface shifted beyond required preservation tolerance')
            shifts.extend(map(int,deltas))
    check(changed_tiles==update['changedTiles'],'Changed tile statistic mismatch')
    check(changed_cells==update['changedCells'],'Changed cell statistic mismatch')
    check(len(record_old)-changed_tiles==update['unchangedTiles'],'Unchanged tile statistic mismatch')
    print('V1_PRESERVATION',map_id,'changed',changed_tiles,'old shift cm max',max(shifts,default=0),flush=True)

    @lru_cache(maxsize=16)
    def triangles(source_index,mesh_id,instance_id):
        source,by_id=sources[source_index]
        item=next(item for index,item in items if index==source_index and item['id']==instance_id)
        return qa.world_triangles(source,by_id[mesh_id],item,plane)
    raw_checks={};samples=[];attempts=[];required_results={token:[]for token in required}
    rng=np.random.default_rng(20261112+list(MAPS).index(map_id))
    def is_required(item,token):
        return token in json.dumps(item,ensure_ascii=False)
    priority=[]
    for token in required:
        matches=[(index,item)for index,item in items if is_required(item,token)]
        check(matches,'Required source actor/instance not present: '+token)
        priority.extend(matches)
    rng.shuffle(items)
    items.sort(key=lambda pair: (0 if re.search(r'warehouse|building|factory|house|bridge|GeneBatch',pair[1]['asset'],re.I)else 1,
        -float(np.prod((np.asarray(pair[1]['world_bounds'][1])-np.asarray(pair[1]['world_bounds'][0]))[:2]))))
    priority+=items
    tested=set();sampled=set();used_cells=set()
    for source_index,item in priority:
        identity=(source_index,item['id'])
        forced=any(is_required(item,token)for token in required)
        if identity in tested or(len(sampled)>=target and not forced):
            continue
        tested.add(identity)
        source,by_id=sources[source_index]
        mesh=by_id[item['mesh_id']]
        raw_key=(source_index,item['mesh_id'])
        if raw_key not in raw_checks:
            raw_checks[raw_key]=source_buffer_check(source,mesh)
        tri,total,up,vertices=triangles(source_index,item['mesh_id'],item['id'])
        if not len(tri):
            attempts.append(dict(instanceId=item['id'],result='no upward face at <=70deg'));continue
        xy_a,xy_b=tri[:,1,:2]-tri[:,0,:2],tri[:,2,:2]-tri[:,0,:2]
        area=np.abs(xy_a[:,0]*xy_b[:,1]-xy_a[:,1]*xy_b[:,0])/2
        order=np.argsort(area)[::-1]
        candidate_cells=[]
        for face in order[:300]:
            center=tri[face].mean(axis=0)
            candidate_cells.append((int(math.floor(origin[1]-center[1])),int(math.floor(center[0]-origin[0]))))
        # Thin structural ledges may have a valid lattice intersection far from
        # every triangle centroid. Independently scan their small world bounds.
        low,high=tri.min(axis=(0,1)),tri.max(axis=(0,1))
        left=max(0,int(math.floor(low[0]-origin[0])));right=min(new_m['columns']-1,int(math.floor(high[0]-origin[0])))
        top=max(0,int(math.floor(origin[1]-high[1])));bottom=min(new_m['rows']-1,int(math.floor(origin[1]-low[1])))
        if max(0,right-left+1)*max(0,bottom-top+1)<=10000:
            candidate_cells.extend((r,c)for r in range(top,bottom+1)for c in range(left,right+1))
        candidate_cells=list(dict.fromkeys(candidate_cells))
        added=0
        for row,col in candidate_cells:
            if row<0 or row>=new_m['rows']or col<0 or col>=new_m['columns']or(row,col)in used_cells:
                continue
            px,py=origin[0]+col+.5,origin[1]-row-.5
            hits=qa.vertical_intersections(tri,px,py)
            terrain=float(new.ground[row:row+2,col:col+2].mean())
            hits=hits[np.abs(hits-terrain)>=.15]
            if not len(hits):
                continue
            baked=new.surface_heights(row,col)
            previous=old.surface_heights(row,col)
            residual=np.array([np.min(np.abs(baked-z))if baked.size else float('inf')for z in hits])
            ok=bool(np.all(residual<=RAY_TOLERANCE_M))
            record=dict(instanceId=item['id'],asset=item['asset'],sourcePackage=item.get('package'),
                sourceComponent=item.get('component'),geometry=mesh['geometry'],sourceVertices=vertices,
                sourceTriangles=total,upwardFaces=up,row=row,col=col,
                independentlyIntersectedHeightsMeters=hits.tolist(),baseHeightsMeters=previous.tolist(),updatedHeightsMeters=baked.tolist(),
                nearestBakedErrorMeters=[float(x)if np.isfinite(x)else None for x in residual],
                sourceGroundMeters=terrain,passWithinSingleQuantizationTolerance=ok)
            samples.append(record)
            for token in required:
                if is_required(item,token):required_results[token].append(record)
            check(ok,'Independent source ray absent from v2: '+item['id']+' row='+str(row)+' col='+str(col))
            added+=1;used_cells.add((row,col))
            if added>=3:
                break
        if not added:
            attempts.append(dict(instanceId=item['id'],asset=item['asset'],result='no eligible cell-centre ray found'))
        else:
            sampled.add(identity)
    minimum=min(10,len(items))
    check(len({s['instanceId']for s in samples})>=minimum,'Too few sampled supplemental source instances')
    for token,records in required_results.items():
        check(records,'Required actor produced no eligible independent rays: '+token)
    dense_required=[]
    for token in required:
        matched=[(index,item)for index,item in items if is_required(item,token)]
        for source_index,item in matched:
            tri,_,_,_=triangles(source_index,item['mesh_id'],item['id'])
            low,high=tri.min(axis=(0,1)),tri.max(axis=(0,1))
            left=max(0,int(math.floor(low[0]-origin[0])));right=min(new_m['columns']-1,int(math.floor(high[0]-origin[0])))
            top=max(0,int(math.floor(origin[1]-high[1])));bottom=min(new_m['rows']-1,int(math.floor(origin[1]-low[1])))
            check(max(0,right-left+1)*max(0,bottom-top+1)<=10000,'Required dense grid exceeds bounded QA budget')
            errors=[];eligible=hit_count=newly_covered=0;worst=None
            for row in range(top,bottom+1):
                for col in range(left,right+1):
                    px,py=origin[0]+col+.5,origin[1]-row-.5
                    hits=qa.vertical_intersections(tri,px,py)
                    terrain=float(new.ground[row:row+2,col:col+2].mean())
                    hits=hits[np.abs(hits-terrain)>=.15]
                    if not len(hits):continue
                    baked=new.surface_heights(row,col);previous=old.surface_heights(row,col)
                    residual=np.array([np.min(np.abs(baked-z))if baked.size else float('inf')for z in hits])
                    check(bool(np.all(residual<=RAY_TOLERANCE_M)),
                        'Required whole-grid source surface missing: '+item['id']+' row='+str(row)+' col='+str(col))
                    eligible+=1;hit_count+=len(hits);errors.extend(map(float,residual))
                    newly_covered+=any(not previous.size or np.min(np.abs(previous-z))>RAY_TOLERANCE_M for z in hits)
                    if worst is None or float(residual.max())>worst['maxErrorMeters']:
                        worst=dict(row=row,col=col,sourceHeightsMeters=hits.tolist(),updatedHeightsMeters=baked.tolist(),
                            maxErrorMeters=float(residual.max()))
            check(eligible>0,'Required geometry has no eligible source grid samples')
            dense_required.append(dict(requiredToken=token,instanceId=item['id'],status='pass',
                method='Independent 3D rays at every 1m cell centre in the required source upward-face bounds',
                boundingCells=(right-left+1)*(bottom-top+1),eligibleCells=eligible,eligibleSourceHits=hit_count,
                cellsNewlyCoveredComparedToBase=int(newly_covered),errorsMeters=metric_summary(errors),worstSample=worst,
                limitedToStaticGridContract=True,notPixelLevelCollisionGuarantee=True))
    report=dict(mapId=map_id,date='2026-11-12',status='pass',generatorImported=False,rasterizerImported=False,
        independentHelper='audit-three-surface-heights-independent.py',
        applicationOrOriginalSourceModified=False,oldHighestSourceCacheRestored=False,
        basePack=str(base_folder),updatedPack=str(new_folder),baseManifestSha256=digest(base_folder/'manifest.json'),
        updatedManifestSha256=digest(new_folder/'manifest.json'),basePackIntegrity=old_integrity,newPackIntegrity=new_integrity,
        registration=dict(plane=plane.tolist(),origin=origin.tolist(),exactExtentMeters=extent.tolist()),
        groundEveryNodeBitwiseEqual=True,supplementBoundsChecks=bounds_checks,
        cellsSurfaceCountNeverDecreased=True,oldModelSampleCount=old_sample_count,
        changedTiles=changed_tiles,changedCells=changed_cells,tilesOutsideSupplementBoundsBitwiseEqual=untouched_tiles,
        oldSurfacePreservation=dict(allowedMeters=old_tolerance_cm/100,
            reason='Original encoded centimetre anchors retained exactly'if exact_anchors else'.12m merge plus .005m rounding at each of two already-quantized endpoints',
            everyOriginalEncodedCentimeterValuePreserved=exact_anchors,
            changedTileNearestNonnegativeShiftCentimeters=metric_summary(shifts),unchangedTileLayersExactlyPreserved=True,
            everyOldLayerHasEqualOrHigherUpdatedMatch=True),
        originalSupplementBufferChecks=list(raw_checks.values()),
        independentNewSurfaceRays=dict(allowedMeters=RAY_TOLERANCE_M,
            reason='.12m source merge plus one .005m half-centimetre quantization',
            sampledInstances=len({s['instanceId']for s in samples}),samples=samples,unsuccessfulCandidates=attempts,
            requiredActors={token:len(records)for token,records in required_results.items()}),
        requiredWholeGridRegression=dense_required,
        caveats=['Static source templates are not online activation/destruction/collision.',
            'Sampled new source rays do not prove full-map completeness or every interior floor.',
            'No independent Android geometry verification.',
            'Source-only actor state selection is audited separately in independent-scene-review.'],
        elapsedSeconds=round(time.monotonic()-started,3))
    return report

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--map',choices=MAPS,required=True,dest='map_id')
    p.add_argument('--base-pack',type=Path)
    p.add_argument('--updated-pack',type=Path)
    p.add_argument('--supplement',type=Path,action='append',required=True)
    p.add_argument('--required-instance',action='append',default=[])
    p.add_argument('--target-instances',type=int,default=15)
    p.add_argument('--require-exact-old-layers',action='store_true')
    a=p.parse_args()
    base=(a.base_pack or ROOT/'public/maps'/(a.map_id+'-surfaces-v1')).resolve()
    updated=(a.updated_pack or ROOT/'public/maps'/(a.map_id+'-surfaces-v2')).resolve()
    version=re.search(r'-surfaces-(v\d+)$',updated.name)
    report_suffix=version.group(1)if version else'incremental'
    output=RESOURCE/'map-basemaps-20261112'/a.map_id/('surface-validation-'+report_suffix+'.json')
    try:
        report=audit(a.map_id,base,updated,[v.resolve()for v in a.supplement],a.required_instance,a.target_instances,a.require_exact_old_layers)
    except Exception as error:
        report=dict(mapId=a.map_id,date='2026-11-12',status='fail',errorType=type(error).__name__,
            error=str(error),generatorImported=False,rasterizerImported=False,applicationOrOriginalSourceModified=False)
        output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n','utf-8')
        raise
    output.write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')
    print('INCREMENTAL_QA_DONE',a.map_id,'pass',str(output),flush=True)

if __name__=='__main__':
    main()

