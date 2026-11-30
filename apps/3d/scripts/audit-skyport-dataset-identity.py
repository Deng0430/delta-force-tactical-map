"""Independently distinguish Skyport gameplay identity from Skyline art-folder names.

Uses original retained PC Dday metadata, not the Chinese labels in model scripts.
No game extraction, source edits or application writes.
"""
import collections
import gzip
import hashlib
import json
from pathlib import Path
import sys

sys.dont_write_bytecode=True
import numpy as np
from scipy.spatial.transform import Rotation

ROOT=Path(__file__).resolve().parents[1]
RESOURCE=ROOT/'resources/pc-1.101.37119.18'
OUTPUT=RESOURCE/'map-audits-20261112/independent-scene-review'
def load(p):return json.loads(p.read_text('utf-8'))
def digest(p):
    with p.open('rb')as f:return hashlib.file_digest(f,'sha256').hexdigest()
def check(v,m):
    if not v:raise AssertionError(m)
def strip_close(a):
    a=np.asarray(a,dtype=float)
    return a[:-1]if len(a)>1 and np.linalg.norm(a[0]-a[-1])<1e-8 else a
def cyclic_error(a,b):
    a,b=strip_close(a),strip_close(b)
    if a.shape!=b.shape:return None
    return min(float(np.linalg.norm(a-np.roll(direction,shift,axis=0),axis=1).max())
        for direction in (b,b[::-1])for shift in range(len(b)))

def main():
    named=RESOURCE/'named-commander-resources'
    level_path=RESOURCE/'air-vehicle-service-audit/Dday_Breakthrough.json'
    info_path=RESOURCE/'air-vehicle-service-audit/MapInfoConfig_Dday_Breakthrough.json'
    app_path=ROOT/'src/config/skyportOfficial.json'
    level,info,app=load(level_path),load(info_path),load(app_path)
    extraction=load(named/'extraction-manifest.json')
    checked=[]
    for p in (level,info):
        entry=p['source'];header=named/entry['file']
        payload=header.with_suffix('.uexp')
        check(digest(header)==p['header_sha256']==entry['sha256'],'Original header SHA mismatch')
        check(digest(payload)==p['payload_sha256'],'Original payload SHA mismatch')
        checked.append(dict(asset=entry['path'],headerSha256=p['header_sha256'],payloadSha256=p['payload_sha256']))
    tables=load(named/'decoded-tables.json')
    config=next(t for t in tables if t['path'].endswith('/MapConfig.uasset'))
    matches=next(t for t in tables if t['path'].endswith('/MatchModeDataConfig.uasset'))
    bindings=[r for r in config['rows']if r['MapID']in(161,165,615,616)]
    expected={161:'Skyline_Breakthrough',615:'Skyline_Breakthrough',165:'Dday_Breakthrough',616:'Dday_Breakthrough'}
    for r in bindings:check(r['LevelName']==expected[r['MapID']],'Native binding changed')
    values=info['exports'][0]['values']
    center=np.asarray(values['WorldCenter'][:2],float);extent=np.asarray(values['WorldExtent'][:2],float)
    check(np.array_equal(center,[97420,-63420])and np.array_equal(extent,[100000,100000]),'Unexpected native Dday calibration')
    by_path={e['object_path']:e for e in level['exports']}
    def transform(e,visited=()):
        name=e['object_path'];check(name not in visited,'Cyclic component chain')
        v=e['values'];check(not any(v.get(k)for k in ('bAbsoluteLocation','bAbsoluteRotation','bAbsoluteScale')),'Absolute transform unsupported')
        pitch,yaw,roll=v.get('RelativeRotation',[0,0,0])
        m=np.eye(4);m[:3,:3]=Rotation.from_euler('ZYX',[yaw,-pitch,-roll],degrees=True).as_matrix()@np.diag(v.get('RelativeScale3D',[1,1,1]))
        m[:3,3]=v.get('RelativeLocation',[0,0,0])
        if v.get('AttachParent')and v['AttachParent']!='None':m=transform(by_path[v['AttachParent']],visited+(name,))@m
        return m
    app_points={p['icon'].removeprefix('q_jd_').upper():p for s in app['pc']['stages']for p in s['points']}
    comparisons=[]
    for actor in level['exports']:
        v=actor.get('values',{});icon=v.get('NameInIcon')
        if not isinstance(icon,str)or'SectorSplineAreaComponent'not in v:continue
        component=by_path[v['SectorSplineAreaComponent']]
        local=np.asarray([p['OutVal']for p in component['values']['SplineCurves']['Position']['Points']],float)
        world=np.c_[local,np.ones(len(local))]@transform(component).T
        cached=np.asarray(component['values']['WorldSplinePoint'],float)
        cache_error=cyclic_error(world[:,:3],cached)
        check(cache_error is not None and cache_error<.02,'Cached world polygon differs from independently transformed original local spline')
        xy=world[:,:2]
        p0=np.c_[-(xy[:,1]-center[1]+extent[1])*256/(2*extent[1]),
            (xy[:,0]-center[0]+extent[0])*256/(2*extent[0])]
        p90=np.c_[-(xy[:,0]-center[0]+extent[0])*256/(2*extent[0]),
            (center[1]+extent[1]-xy[:,1])*256/(2*extent[1])]
        candidates=[(key,point,cyclic_error(p0,np.asarray(point['capturable'],float)))for key,point in app_points.items()]
        candidates=[value for value in candidates if value[2]is not None]
        check(candidates,'No application polygon has matching source vertex count')
        app_icon,app_point,_=min(candidates,key=lambda candidate:candidate[2])
        target=np.asarray(app_point['capturable'],float)
        error0=cyclic_error(p0,target);error90=cyclic_error(p90,target)
        check(error0 is not None and error0*7.8125<.01,'P0 fails original objective registration: '+icon)
        comparisons.append(dict(actor=actor['name'],nativeIcon=icon,applicationIcon=app_icon,component=component['object_path'],
            worldVerticesUEcm=world[:,:3].tolist(),cachedWorldMaximumDifferenceCm=cache_error,
            sourcePoints=len(strip_close(p0)),applicationPoints=len(strip_close(target)),
            P0MaxErrorMeters=error0*7.8125,P90MaxErrorMeters=None if error90 is None else error90*7.8125))
    check(len(comparisons)==7,'Expected seven independently matched source objectives')
    refs=sorted({n.split('.',1)[0]for n in level['names']if n.startswith(('/Game/Maps/BuildMaps_HD/Skyline/','/Game/Maps/Skyline/'))})
    runtime=[n for n in refs if'/BuildMaps_HD/Skyline/Runtime/'in n]
    check(refs and runtime,'Native gameplay level has no Skyline static-art references')
    indexes=sorted((named/'indexes').glob('*.json.gz'))+sorted((RESOURCE/'map-index-extension-20261112/indexes').glob('*.json.gz'))
    catalog={'Dday':set(),'Skyline':set()}
    for file in indexes:
        idx=json.loads(gzip.decompress(file.read_bytes()))
        for entry in idx['matches']:
            name=entry['path']
            for world in catalog:
                if name.startswith(('../../../DeltaForce/Content/Maps/BuildMaps_HD/'+world+'/',
                    '../../../DeltaForce/Content/Maps/'+world+'/')):catalog[world].add(name)
    source_terrain=RESOURCE/'maps/skyline/source-data/terrain-heightfield.npz'
    with np.load(source_terrain,allow_pickle=False)as t:
        xs,ys=t['x_m'],t['y_ue_m'];matrix=t['matrix_blender']
        terrain=dict(shape=list(t['height_m'].shape),localXMeters=[float(xs.min()),float(xs.max())],
            localYUEBandMeters=[float(ys.min()),float(ys.max())],componentMatrixBlender=matrix.tolist(),
            sha256=digest(source_terrain))
    projection_world_bounds=dict(xMeters=((center[0]+np.array([-1,1])*extent[0])/100).tolist(),
        yUEMeters=((center[1]+np.array([-1,1])*extent[1])/100).tolist())
    report=dict(date='2026-11-12',status='pass',sourceReadOnly=True,
        identity='Skyport application matches native Dday_Breakthrough gameplay; Dday directly references Skyline art/interactor world',
        notInferredFromHistoricalChineseModelLabels=True,
        nativeMapBindings=[dict(MapID=r['MapID'],LevelName=r['LevelName'],LevelFullPath=r['LevelFullPath'])for r in bindings],
        nativeCommanderMatchRows=[r for r in matches['rows']if r['MapID']in(615,616)],
        nativeOriginalPackageHashChecks=checked,
        application=dict(file=str(app_path),sha256=digest(app_path),source=app['source'],mapId=app['mapId']),
        mapInfo=dict(asset=info['source']['path'],worldCenterXYcm=center.tolist(),worldExtentXYcm=extent.tolist(),
            miniMapSceneRotationRaw=values['MiniMapSceneRotation'],verifiedProjection='P0',metersPerMapUnit=7.8125,
            verifiedBy='Independent SciPy full-transform original local spline reconstruction and cyclic/reversed vertex registration'),
        objectiveComparisons=comparisons,nativeSkylineArtReferences=refs,nativeSkylineRuntimeArtReferences=runtime,
        installedIndexCount=len(indexes),uniqueInstalledArtAssetPaths={k:len(v)for k,v in catalog.items()},
        noSeparateDdayArtDirectoryInIndexedAssets=not bool(catalog['Dday']),
        sourceTerrain=terrain,projectedMapWorldBounds=projection_world_bounds,
        heightCoverageWarning='Registered 2000m Dday map extends beyond retained Skyline CDLOD in west/south map bands under verified P0. Do not shift terrain, fill zero or silently extrapolate. Additional source or explicit unavailable coverage required.',
        limitations=['Different gameplay MapIDs do not establish different art worlds; direct native references prove reuse here.',
            'Indexed presence and source references do not prove every Skyline level simultaneously active in every Dday stage.',
            'P0 polygon registration is independently proven; MiniMapSceneRotation=90 alone is not the world projection.',
            'Static PC art identity does not prove Android geometry or online destruction state.'])
    OUTPUT.mkdir(parents=True,exist_ok=True)
    target=OUTPUT/'skyport-dataset-identity-independent.json'
    target.write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')
    print('SKYPORT_IDENTITY_QA pass','objectives',len(comparisons),'P0maxMeters',max(x['P0MaxErrorMeters']for x in comparisons),
        'P90minMeters',min(x['P90MaxErrorMeters']for x in comparisons),'refs',len(refs),'runtimeRefs',len(runtime),str(target),flush=True)

if __name__=='__main__':main()

