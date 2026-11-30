"""Evidence-only Dday/Skyline identity, native polygon axes and terrain coverage.

Reads retained native package metadata, original 1m CDLOD and the 2D built-in
official snapshot. Does not edit application calibration or any model/source.
"""
import collections
import hashlib
import json
from pathlib import Path
import sys

sys.dont_write_bytecode=True
import numpy as np
from inspect_cracked_detail import component_matrix
from pc_blueprint_inheritance import resolver_from_metadata

ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'resources/pc-1.101.37119.18/maps/skyline'
OUT=BASE/'metric-audit'


def read(path):return json.loads(path.read_text('utf-8'))
def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def save(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(data,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')


def main():
    level_path=OUT/'decoded-packages/Dday_Breakthrough.json'
    info_path=OUT/'decoded-packages/MapInfoConfig_Dday_Breakthrough.json'
    official_path=ROOT/'src/config/skyportOfficial.json'
    p,info,official=read(level_path),read(info_path),read(official_path)
    values=info['exports'][0]['values']
    center=np.array(values['WorldCenter'][:2]);extent=np.array(values['WorldExtent'][:2])
    if not np.array_equal(center,[97420,-63420]) or not np.array_equal(extent,[100000,100000]):
        raise ValueError('Native Dday calibration changed; review instead of assuming old axes')
    by_path={e['object_path']:i for i,e in enumerate(p['exports'],1)}
    def local_index(ref):
        if ref in by_path:return by_path[ref]
        left,right=ref.split(':',1)
        return by_path[left.rsplit('.',1)[-1]+'.'+right]
    def project(xyz,rotation):
        xyz=np.asarray(xyz,float);x,y=xyz[:,0],xyz[:,1]
        if rotation=='P0':return np.column_stack((-(y-center[1]+extent[1])*256/(extent[1]*2),
                                                (x-center[0]+extent[0])*256/(extent[0]*2)))
        return np.column_stack((-(x-center[0]+extent[0])*256/(extent[0]*2),
                                 (center[1]+extent[1]-y)*256/(extent[1]*2)))
    application=[]
    for stage in official['pc']['stages']:
        for point in stage['points']:
            polygon=np.array(point['capturable'])
            if np.array_equal(polygon[0],polygon[-1]):polygon=polygon[:-1]
            application.append(dict(name=point['name'],stage=stage['id'],points=polygon,centroid=polygon.mean(axis=0)))
    comparisons=[]
    for export_index,e in enumerate(p['exports'],1):
        v=e['values']
        if 'NameInIcon' not in v:continue
        ci=local_index(v['SectorSplineAreaComponent']);cv=p['exports'][ci-1]['values']
        if isinstance(cv.get('WorldSplinePoint'),list):world=np.asarray(cv['WorldSplinePoint'])
        else:
            local=np.array([q['OutVal'] for q in cv['SplineCurves']['Position']['Points']])
            matrix=component_matrix(p,ci);world=local@matrix[:3,:3].T+matrix[:3,3]
        comparison=dict(actor=e['name'],actorExport=export_index,componentExport=ci,icon=v['NameInIcon'],
                        worldVerticesUEcm=world.tolist(),nativeVertexCount=len(world))
        for rotation in ('P0','P90'):
            projected=project(world,rotation)
            nearest=min(application,key=lambda a:np.linalg.norm(a['centroid']-projected.mean(axis=0)))
            target=nearest['points'];error=None
            if len(target)==len(projected):
                error=min(float(np.linalg.norm(np.roll(q,k,axis=0)-target,axis=1).max())
                          for q in (projected,projected[::-1]) for k in range(len(q)))
            comparison[rotation]=dict(nearestApplication=nearest['name'],applicationStage=nearest['stage'],
                applicationVertexCount=len(target),centroidErrorMapUnits=float(np.linalg.norm(nearest['centroid']-projected.mean(axis=0))),
                cyclicMaximumVertexErrorMapUnits=error,cyclicMaximumVertexErrorMeters=error*7.8125 if error is not None else None)
        if comparison['P0']['cyclicMaximumVertexErrorMeters'] is None or comparison['P0']['cyclicMaximumVertexErrorMeters']>.01:
            raise ValueError('A native Dday polygon no longer supports the P0 registration')
        comparisons.append(comparison)
    if len(comparisons)!=7:raise ValueError('Expected seven independent native Dday capture polygons')
    refs=[n for n in p['names'] if n.startswith('/Game/Maps/') and '.' not in n]
    art_refs=[n for n in refs if '/Skyline/' in n or '/Skyline_' in n]
    base_metadata=read(BASE/'scene-packages.json')
    metadata_exports=0
    for package in base_metadata['packages']:
        resolve=resolver_from_metadata(package)
        for export in package['exports']:
            if resolve(export['class_index'])!=export['class']:
                raise ValueError('Retained header FPackageIndex class resolution changed')
            metadata_exports+=1
    with np.load(BASE/'source-data/terrain-heightfield.npz',allow_pickle=False) as data:
        xs,ys=data['x_m'],data['y_ue_m'];matrix=data['matrix_blender']
        if not np.array_equal(matrix,np.eye(4)):raise ValueError('Review changed terrain component transform')
        if not np.all(np.diff(xs)==1) or not np.all(np.diff(ys)==1):raise ValueError('Expected original 1m lattice')
        coverage_all=bool(np.all(data['coverage']))
        shape=list(data['height_m'].shape)
        source_bounds=dict(xMeters=[float(xs[0]),float(xs[-1])],ueYMeters=[float(ys[0]),float(ys[-1])])
    full_origin=np.array([(center[0]-extent[0])/100,-(center[1]-extent[1])/100])
    crop=dict(left=26,top=0,right=2000,bottom=1634)
    sample_origin=full_origin+[crop['left'],-crop['top']]
    southeast=full_origin+[crop['right'],-crop['bottom']]
    x_indices=np.arange(crop['left'],crop['right']+1)+full_origin[0]-xs[0]
    y_indices=np.arange(crop['top'],crop['bottom']+1)-full_origin[1]-ys[0]
    if not (x_indices.min()>=0 and x_indices.max()<len(xs)-1 and y_indices.min()>=0 and y_indices.max()<len(ys)-1):
        raise ValueError('Proposed integer crop lacks genuine bilinear neighbor samples')
    scale=float(extent[0]*.02/256)
    bounds=dict(west=crop['left']/scale,east=crop['right']/scale,north=-crop['top']/scale,south=-crop['bottom']/scale)
    source_dir=BASE/'blueprint-supplement/source-data'
    assembly,meshes=read(source_dir/'assembly-manifest.json'),read(source_dir/'mesh-manifest.json')
    if assembly['mapId']!='skyport' or meshes['mapId']!='skyport' or assembly['failures'] or meshes['failures']:
        raise ValueError('Supplement identity or geometry failures must be reviewed')
    extraction=read(BASE/'blueprint-supplement/extraction-manifest.json')
    source_report=dict(sourceDirectory=str(source_dir),mapId='skyport',modelArtWorld='Skyline',
        meshes=len(meshes['meshes']),structureInstances=len(assembly['instances']),geometryFailures=assembly['failures'],
        assemblySha256=digest(source_dir/'assembly-manifest.json'),meshSha256=digest(source_dir/'mesh-manifest.json'),
        retainedRawBytes=sum(i['bytes'] for i in extraction.values()),retainedRawFiles=len(extraction),
        counterIsNotBuildingCount=True)
    report=dict(officialMapId='skyport',nativeGameplayLevel='Dday_Breakthrough',normalMapID=165,commanderMapID=616,
        modelArtWorld='Skyline',mapInfoSource=info['source'],mapInfoHeaderSha256=info['header_sha256'],mapInfoPayloadSha256=info['payload_sha256'],
        nativeLevelHeaderSha256=p['header_sha256'],nativeLevelPayloadSha256=p['payload_sha256'],
        worldCenterXYcm=center.tolist(),worldExtentXYcm=extent.tolist(),metersPerMapUnit=scale,
        nativeMiniMapSceneRotation=values['MiniMapSceneRotation'],verifiedFullMapProjection='P0',
        worldToMapPlaneFromBlender=[[1,0],[0,1]],projection=dict(lat='-(Y+163420)*256/200000',lng='(X+2580)*256/200000'),
        objectivePolygonCount=len(comparisons),matchedNativeVertices=sum(i['nativeVertexCount'] for i in comparisons),
        maximumP0VertexErrorMeters=max(i['P0']['cyclicMaximumVertexErrorMeters'] for i in comparisons),
        objectiveProjectionComparisons=comparisons,nativeExplicitSkylineArtReferences=len(art_refs),
        skylineArtReferenceGroups=dict(collections.Counter('/'.join(n.split('/')[:6]) for n in art_refs)),
        skylineArtReferences=art_refs,retainedHeaderMetadataResolverValidation=dict(packages=len(base_metadata['packages']),exports=metadata_exports,allNativeClassesMatch=True),
        terrain=dict(sourceShape=shape,sourceXYBounds=source_bounds,componentMatrixBlender=matrix.tolist(),coverageAll=coverage_all,
                     originalStepMeters=1,fullMapOriginBlenderMeters=full_origin.tolist(),fullMapGridCoverageMeters=[2000,2000],
                     fullMapNotFullyCovered=True,nativeCoverageClippedToMapBounds=dict(west=3.3024,east=256,north=0,south=-209.1776),
                     proposedConservativeIntegerCrop=crop,croppedColumns=crop['right']-crop['left'],croppedRows=crop['bottom']-crop['top'],
                     croppedOriginBlenderMeters=sample_origin.tolist(),croppedSoutheastBlenderMeters=southeast.tolist(),croppedMapBounds=bounds,
                     allCroppedGridNodesAndBilinearNeighborsInsideOriginalCDLOD=True,unknownMarginsFilled=False),
        supplementalSource=source_report,unparsedNativeFields=p['property_failures'],
        caveats=['P0 is supported by seven native polygons; MiniMapSceneRotation=90 is not applied as a full-map rotation.',
                 'Dday directly references Skyline art-world resources. This proves source-world reuse, not every runtime actor/state activation.',
                 'Only the conservative cropped CDLOD domain can supply terrain; missing sea/outside coverage is not filled with zero.',
                 'Geometry is a static PC reference, not Android geometry parity or real-time collision.',
                 'Seven polygon matches prove coordinates, not capture activation status.'])
    save(OUT/'dataset-identity-and-registration.json',report)
    print(json.dumps(dict(report=str(OUT/'dataset-identity-and-registration.json'),projection='P0',vertices=report['matchedNativeVertices'],maximumErrorMeters=report['maximumP0VertexErrorMeters'],crop=bounds,source=source_report),ensure_ascii=False),flush=True)


if __name__=='__main__':main()
