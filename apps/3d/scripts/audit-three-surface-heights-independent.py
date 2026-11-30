"""Read-only independent QA of the three PC static surface-height datasets.

This deliberately does not import the baker, its terrain sampler or rasterizer.
Terrain: scipy RegularGridInterpolator over the original CDLOD height lattice.
Models: full 3D Moller-Trumbore vertical rays against original source triangles.
Only the JSON QA reports under map-basemaps-20261112 are written.
"""
import argparse
import base64
import collections
import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import sys
import time

sys.dont_write_bytecode = True
import numpy as np
from scipy.interpolate import RegularGridInterpolator

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT/'resources/pc-1.101.37119.18/map-basemaps-20261112'
CASES = {
    'ascent': ('ascension', 'highest-source', 2000),
    'flashpoint': ('threshold', 'highest-source', 1264),
    'stormeye': ('navalbattle-height', None, 1745),
}
# The documented source-exclusion contract is checked locally, not imported.
EXCLUDED = re.compile(r'/foliage/|/vegetation/|/plants/|/trees?/|/decal|/vfx/|/effects/|/sky/|'
                      r'/fog/|/fog_hd/|/window/|/fence/|/environment/vehicle/|grass|bush|tree_|'
                      r'cable|powerline|antenna|windblade|turbineblade|signboard|streetlight|lamp_', re.I)
BUILDING = re.compile(r'building|bridge|warehouse|factory|house|roof', re.I)
NOT_BUILDING = re.compile(r'/props/|_props_|/rocks/|branding|door|/ground/|/far/|roadsurface|cordon|crashproof|'
                          r'electricbox|rockwall|tunner|pipeline|pipe_|stair|handrail|railing', re.I)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(2**20), b''):
            h.update(block)
    return h.hexdigest()


def load(path):
    return json.loads(path.read_text('utf-8'))


def check(ok, message):
    if not ok:
        raise AssertionError(message)


def describe(values):
    a = np.asarray(values, dtype=float)
    return dict(count=int(a.size), min=float(a.min()), max=float(a.max()),
                mean=float(a.mean()), p50=float(np.percentile(a, 50)),
                p95=float(np.percentile(a, 95))) if a.size else dict(count=0)


class TileSet:
    def __init__(self, folder, manifest):
        self.folder, self.manifest = folder, manifest
        self.tiles = {}
        self.ground = np.full((manifest['rows']+1, manifest['columns']+1), np.nan, dtype=np.float32)
        self.seams = dict(comparisons=0, nodes=0, mismatches=0)

    def audit(self):
        m = self.manifest
        expected = {(x, y) for y in range(math.ceil(m['rows']/m['tileSize']))
                    for x in range(math.ceil(m['columns']/m['tileSize']))}
        total_samples = total_cells = max_layers = total_bytes = 0
        counts_of_layers = collections.Counter()
        layer_extrema = [float('inf'), -float('inf')]
        tile_evidence = []
        for item in m['tiles']:
            key = (item['x'], item['y'])
            check(key in expected and key not in self.tiles, 'Tile duplicate or out of bounds: '+str(key))
            check(item['file'] == f'{key[0]}_{key[1]}.json', 'Unexpected tile filename')
            path = self.folder/item['file']
            serialized = path.read_bytes()
            check(len(serialized) == item['bytes'], 'Envelope byte count mismatch: '+item['file'])
            envelope = json.loads(serialized)
            check(envelope['format'] == 'deltaforce-map-surface-tile' and envelope['version'] == 1
                  and envelope['encoding'] == 'gzip-base64', 'Invalid transport schema')
            compressed = base64.b64decode(envelope['data'], validate=True)
            check(len(compressed) == item['compressedBytes'], 'Compressed byte count mismatch')
            check(compressed[:2] == b'\x1f\x8b', 'Not gzip')
            raw = gzip.decompress(compressed)  # Includes independent gzip CRC and ISIZE checking.
            check(len(raw) == item['rawBytes'] and hashlib.sha256(raw).hexdigest() == item['rawSha256'],
                  'Raw tile hash/size mismatch: '+item['file'])
            magic, width, height, surfaces, ground_nodes = struct.unpack_from('<4sHHII', raw)
            left, top = key[0]*m['tileSize'], key[1]*m['tileSize']
            check(magic == b'MSF1', 'Wrong binary magic')
            check(width == min(m['tileSize'], m['columns']-left)
                  and height == min(m['tileSize'], m['rows']-top), 'Wrong edge tile dimensions')
            check(ground_nodes == (height+1)*(width+1), 'Wrong terrain lattice node count')
            pointer = 16
            ground = np.frombuffer(raw, dtype='<f4', count=ground_nodes, offset=pointer).reshape(height+1,width+1)
            pointer += ground_nodes*4
            offsets = np.frombuffer(raw, dtype='<u4', count=width*height+1, offset=pointer)
            pointer += (width*height+1)*4
            heights = np.frombuffer(raw, dtype='<i4', count=surfaces, offset=pointer)
            pointer += surfaces*4
            check(pointer == len(raw), 'Unexpected bytes at end of binary')
            check(np.isfinite(ground).all(), 'Non-finite terrain node')
            check(offsets[0] == 0 and offsets[-1] == surfaces
                  and np.all(offsets[1:] >= offsets[:-1]), 'Invalid cell-surface index')
            counts = np.diff(offsets).astype(np.int64)
            starts = offsets[:-1]
            if surfaces > 1:
                pair_is_within_cell = np.ones(surfaces-1, bool)
                boundaries = starts[(starts > 0) & (starts < surfaces)].astype(int)-1
                pair_is_within_cell[boundaries] = False
                check(np.all(np.diff(heights.astype(np.int64))[pair_is_within_cell] <= 0),
                      'Surface layers not sorted descending')
            if surfaces:
                layer_extrema[0] = min(layer_extrema[0], int(heights.min())/100)
                layer_extrema[1] = max(layer_extrema[1], int(heights.max())/100)
            existing = self.ground[top:top+height+1,left:left+width+1]
            present = np.isfinite(existing)
            if present.any():
                self.seams['comparisons'] += 1
                self.seams['nodes'] += int(present.sum())
                self.seams['mismatches'] += int(np.count_nonzero(existing[present] != ground[present]))
                check(np.array_equal(existing[present], ground[present]), 'Shared-edge terrain seam mismatch')
            existing[:] = ground
            self.tiles[key] = (width, height, offsets.copy(), heights.copy())
            total_samples += surfaces
            total_cells += int(np.count_nonzero(counts))
            max_layers = max(max_layers, int(counts.max()))
            total_bytes += len(serialized)
            counts_of_layers.update(map(int, counts))
            tile_evidence.append(dict(file=item['file'], rawSha256=item['rawSha256'],
                                      envelopeSha256=hashlib.sha256(serialized).hexdigest(),
                                      width=width, height=height, surfaceSamples=surfaces))
        check(set(self.tiles) == expected, 'Missing tiles')
        check(np.isfinite(self.ground).all(), 'Missing terrain coverage')
        check(sum(counts_of_layers.values()) == m['columns']*m['rows'], 'Grid-cell coverage mismatch')
        for name, actual in [('modelSurfaceSamples',total_samples),('cellsWithModelSurfaces',total_cells),
                             ('maxLayersAtCell',max_layers),('tileBytes',total_bytes),('overflowCells',0)]:
            check(m['statistics'][name] == actual, 'Statistics mismatch: '+name)
        return dict(status='pass', tiles=len(self.tiles), gzipCRCAndSizeVerified=True, rawSHA256Verified=True,
                    indexBoundsAndLayerOrderVerified=True, fullGridCoverage=True,
                    sharedEdges=self.seams, cells=m['columns']*m['rows'],
                    statistics=dict(modelSurfaceSamples=total_samples,cellsWithModelSurfaces=total_cells,
                                    maxLayersAtCell=max_layers,tileBytes=total_bytes,overflowCells=0),
                    surfaceHeightRangeMeters=layer_extrema,terrainHeightRangeMeters=[float(self.ground.min()),float(self.ground.max())],
                    layerCountHistogram=dict(sorted(counts_of_layers.items())), tileEvidence=tile_evidence)

    def surface_heights(self, row, col):
        size = self.manifest['tileSize']
        width, height, offsets, heights = self.tiles[(col//size,row//size)]
        cell = (row%size)*width+col%size
        return heights[offsets[cell]:offsets[cell+1]].astype(float)/100


def registration(manifest, calibration):
    plane = np.asarray(calibration['worldToMapPlaneFromBlender'], dtype=float)
    ue_center = np.asarray(calibration['worldCenterXYcm'], dtype=float)/100
    blender_center = ue_center*np.array([1,-1])
    plane_center = np.dot(plane, blender_center)
    size = np.dot(np.abs(plane),np.asarray(calibration['worldExtentXYcm'],dtype=float)/50)
    origin = plane_center+np.array([-size[0]/2,size[1]/2])
    check(np.array_equal(np.asarray(manifest['worldToMapPlaneFromBlender']),plane), 'Projection matrix mismatch')
    check(np.allclose(manifest['samplingOriginAlignedMeters'],origin,atol=1e-10), 'Sampling origin mismatch')
    check(np.allclose(manifest['worldOriginBlenderMeters'],np.linalg.solve(plane,origin),atol=1e-10), 'World origin mismatch')
    check([manifest['columns'],manifest['rows']] == np.ceil(size).astype(int).tolist(), 'Ceil grid-size mismatch')
    check(np.allclose(size/np.asarray(calibration['mapUnitsXY']),manifest['metersPerMapUnit']), 'Metric scale mismatch')
    return plane, origin, size


def terrain_qa(source, tiles, plane, origin, rng):
    m = tiles.manifest
    with np.load(source/'terrain-heightfield.npz', allow_pickle=False) as data:
        heights = data['height_m'].astype(float)
        xs, ys, component = data['x_m'].astype(float), data['y_ue_m'].astype(float), data['matrix_blender'].astype(float)
        coverage = data['coverage'] if 'coverage' in data else None
    check(np.all(np.diff(xs)==1) and np.all(np.diff(ys)==1), 'Not original 1m source lattice')
    check(np.max(np.abs(component[:2,2])) < 1e-12, 'Unexpected tilted terrain')
    # Independent library interpolation, with axis names taken from the raw NPZ.
    interpolator = RegularGridInterpolator((ys,xs),heights,method='linear',bounds_error=True)
    positions = {(0,0),(m['rows'],0),(0,m['columns']),(m['rows'],m['columns']),
                 (m['rows']//2,m['columns']//2)}
    positions.update((int(r),int(c)) for r,c in zip(rng.integers(0,m['rows']+1,640),
                                                  rng.integers(0,m['columns']+1,640)))
    rows,cols = np.asarray(sorted(positions),dtype=int).T
    aligned = np.column_stack((origin[0]+cols,origin[1]-rows))
    blender = np.linalg.solve(plane,aligned.T).T
    world_reference = np.column_stack((blender,np.zeros(len(rows)),np.ones(len(rows))))
    local = np.linalg.solve(component,world_reference.T).T
    raw = interpolator(np.column_stack((-local[:,1],local[:,0])))
    local[:,2]=raw
    expected = (component@local.T).T[:,2]
    actual = tiles.ground[rows,cols].astype(float)
    residual = np.abs(expected-actual)
    check(float(residual.max()) <= .0001, 'Independent terrain height mismatch: '+str(float(residual.max())))
    samples = [dict(row=int(r),col=int(c),rawLocalHeightMeters=float(h),worldExpectedMeters=float(e),
                    bakedMeters=float(a),absoluteErrorMeters=float(abs(e-a)))
               for r,c,h,e,a in zip(rows,cols,raw,expected,actual)]
    return dict(status='pass',method='scipy RegularGridInterpolator on raw y_ue_m/x_m CDLOD lattice; inverse full component transform; forward world Z',
                notImportedFromGenerator=True,sampleCount=len(samples),toleranceMeters=.0001,
                componentMatrixBlender=component.tolist(),sourceShape=list(heights.shape),
                sourceXYRangeMeters=[[float(xs[0]),float(xs[-1])],[float(ys[0]),float(ys[-1])]],
                sourceCoverageAll=bool(np.all(coverage)) if coverage is not None else None,
                errorsMeters=describe(residual),unscaledVsBakedMaxMeters=float(np.max(np.abs(raw-actual))),samples=samples)


def world_triangles(source, mesh, item, plane):
    with np.load(source/mesh['geometry'], allow_pickle=False) as data:
        vertices = data['vertices'].astype(float)
        faces = data['faces'].astype(np.int64)
    check(vertices.ndim==2 and vertices.shape[1]==3 and np.isfinite(vertices).all(), 'Invalid source vertices')
    check(faces.ndim==2 and faces.shape[1]==3 and faces.min()>=0 and faces.max()<len(vertices), 'Invalid source triangle indices')
    matrix = np.asarray(item['matrix_blender'],dtype=float)
    world = np.column_stack((vertices,np.ones(len(vertices))))@matrix.T
    world[:,:2] = world[:,:2]@plane.T
    local_tri = vertices[faces]
    # Outward normals transformed with inverse transpose, independently of winding handedness.
    normal = np.cross(local_tri[:,1]-local_tri[:,0],local_tri[:,2]-local_tri[:,0])@np.linalg.inv(matrix[:3,:3])
    norm = np.linalg.norm(normal,axis=1)
    accepted = (norm>1e-12)&(normal[:,2]>=norm*math.cos(math.radians(70)))
    tri = world[faces[accepted],:3]
    return tri, int(len(faces)), int(np.count_nonzero(accepted)), len(vertices)


def vertical_intersections(triangles, px, py):
    """Classic Moller-Trumbore rays in full world 3D, not 2D rasterizer barycentrics."""
    if not len(triangles):
        return np.empty(0)
    ztop = float(triangles[:,:,2].max())+10
    ray_origin = np.array([px,py,ztop])
    direction = np.array([0.,0.,-1.])
    edge1,edge2 = triangles[:,1]-triangles[:,0],triangles[:,2]-triangles[:,0]
    pvec = np.cross(direction,edge2)
    determinant = np.einsum('ij,ij->i',edge1,pvec)
    valid = np.abs(determinant)>1e-12
    inverse = np.zeros(len(triangles));inverse[valid]=1/determinant[valid]
    tvec=ray_origin-triangles[:,0]
    u=np.einsum('ij,ij->i',tvec,pvec)*inverse
    qvec=np.cross(tvec,edge1)
    v=(qvec@direction)*inverse
    distance=np.einsum('ij,ij->i',edge2,qvec)*inverse
    valid &= (u>=-1e-7)&(v>=-1e-7)&(u+v<=1+1e-7)&(distance>=0)
    return np.sort(ztop-distance[valid])[::-1]


def model_qa(source, assembly, meshes, tiles, plane, origin, rng, target=30):
    m = tiles.manifest
    mesh_by_id={mesh['id']:mesh for mesh in meshes['meshes']}
    chosen=[];seen=set();skipped=collections.Counter()
    for item in assembly['instances']:
        if item['render_role']!='source_geometry':skipped['hidden_reference']+=1;continue
        if EXCLUDED.search(item['asset']):skipped['vegetation_thin_or_decorative_asset']+=1;continue
        lo,hi=np.asarray(item['world_bounds'])
        corners=np.array([[lo[0],lo[1]],[lo[0],hi[1]],[hi[0],lo[1]],[hi[0],hi[1]]])@plane.T
        lo2,hi2=corners.min(axis=0),corners.max(axis=0)
        if hi2[0]<origin[0] or lo2[0]>origin[0]+m['columns'] or hi2[1]<origin[1]-m['rows'] or lo2[1]>origin[1]:
            skipped['outside_basemap']+=1;continue
        identity=(item['mesh_id'],tuple(np.round(np.asarray(item['matrix_blender']).ravel(),5)))
        if identity in seen:skipped['same_asset_same_transform']+=1;continue
        seen.add(identity);chosen.append(item)
    check(len(assembly['instances'])==m['statistics']['sourceInstances'], 'Source instance count mismatch')
    check(len(chosen)==m['statistics']['sampledInstances'], 'Chosen source instance count mismatch')
    check(dict(skipped)==m['statistics']['skipped'], 'Source exclusions/counts mismatch')
    candidates=[i for i in chosen if BUILDING.search(i['asset']) and not NOT_BUILDING.search(i['asset'])]
    rng.shuffle(candidates)
    # Prefer different source assets before testing duplicate placements of one asset.
    unique=[];repeated=[];visited=set()
    for item in candidates:
        if item['mesh_id'] in visited:repeated.append(item)
        else:unique.append(item);visited.add(item['mesh_id'])
    priority=lambda i: 0 if re.search(r'bridge|roof|warehouse|factory|house',i['asset'],re.I) else 1
    candidates=sorted(unique,key=priority)+repeated
    samples=[];attempts=[];failures=[];used_cells=set()
    for item in candidates:
        if len(samples)>=target:break
        mesh=mesh_by_id[item['mesh_id']]
        tri,total,up,vertices=world_triangles(source,mesh,item,plane)
        if len(tri)==0:
            attempts.append(dict(instanceId=item['id'],result='no upward face under 70 degrees'));continue
        edge_a,edge_b=tri[:,1,:2]-tri[:,0,:2],tri[:,2,:2]-tri[:,0,:2]
        projected_area=np.abs(edge_a[:,0]*edge_b[:,1]-edge_a[:,1]*edge_b[:,0])*.5
        indices=np.flatnonzero(projected_area>.2)
        if not len(indices):
            attempts.append(dict(instanceId=item['id'],result='no sufficiently wide triangle'));continue
        weight=projected_area[indices]/projected_area[indices].sum()
        test_indices=rng.choice(indices,size=min(50,len(indices)),replace=False,p=weight)
        sampled=False
        for face_index in test_indices:
            centroid=tri[face_index].mean(axis=0)
            col=int(math.floor(centroid[0]-origin[0]));row=int(math.floor(origin[1]-centroid[1]))
            if row<0 or row>=m['rows'] or col<0 or col>=m['columns'] or (row,col) in used_cells:continue
            px,py=origin[0]+col+.5,origin[1]-row-.5
            hits=vertical_intersections(tri,px,py)
            terrain=float(tiles.ground[row:row+2,col:col+2].mean())
            before_filter=len(hits)
            hits=hits[np.abs(hits-terrain)>=.15]
            if not len(hits):continue
            actual=tiles.surface_heights(row,col)
            residual=np.array([np.min(np.abs(actual-z)) if actual.size else float('inf') for z in hits])
            tolerance=.12+.005+1e-6
            ok=bool(np.all(residual<=tolerance))
            record=dict(instanceId=item['id'],asset=item['asset'],meshId=item['mesh_id'],
                        geometry=mesh['geometry'],geometrySha256=digest(source/mesh['geometry']),
                        sourceLODSelection=mesh.get('lod_selection'),sourceVertices=vertices,sourceTriangles=total,
                        upwardTrianglesAtMost70Degrees=up,row=row,col=col,mapAlignedXYMeters=[px,py],
                        mapLatLng=[-(row+.5)/m['metersPerMapUnit'],(col+.5)/m['metersPerMapUnit']],
                        independentlyIntersectedHeightsMeters=hits.tolist(),bakedCellHeightsMeters=actual.tolist(),
                        groundMeanMeters=terrain,hitsBeforeGroundCoincidenceFilter=before_filter,
                        nearestBakedErrorsMeters=residual.tolist(),passWithinMergeAndQuantizationTolerance=ok)
            samples.append(record);used_cells.add((row,col));sampled=True
            if not ok:failures.append(record)
            break
        if not sampled:attempts.append(dict(instanceId=item['id'],asset=item['asset'],result='no eligible cell-centre intersection found; not interpreted as missing floors'))
        if len(samples)%10==0 and sampled:print('MODEL_QA',m['mapId'],len(samples),'failures',len(failures),flush=True)
        if len(attempts)>500:break
    check(len(samples)>=10, 'Fewer than 10 real building/bridge source instances yielded valid sample rays')
    errors=[e for s in samples for e in s['nearestBakedErrorsMeters']]
    return dict(status='pass' if not failures and len(samples)>=target else 'fail',
                method='Independent Moller-Trumbore vertical 3D rays on source highest render LOD, outward normal via inverse-transpose, not generator rasterizer',
                importedGenerator=False,targetSampleInstances=target,sampledInstances=len(samples),
                uniqueSampledAssets=len({s['meshId'] for s in samples}),candidateBuildingInstances=len(candidates),
                matchingRule='Every eligible source hit must have a baked cell layer within .12m merge + .005m half-centimetre quantization; additional overlapping-instance layers are permitted',
                maximumAllowedErrorMeters=.125001,maxSlopeDegrees=70,terrainCoincidenceThresholdMeters=.15,
                errorsMeters=describe(errors),failedSamples=len(failures),samples=samples,
                unsuccessfulCandidates=attempts,sourceInstanceSelectionVerified=True)


def audit_one(map_id):
    started=time.monotonic()
    source_key,variant,expected_size=CASES[map_id]
    source=ROOT/'resources/pc-1.101.37119.18/maps'/source_key/'source-data'
    mesh_name='mesh-manifest'+('-'+variant if variant else '')+'.json'
    assembly_name='assembly-manifest'+('-'+variant if variant else '')+'.json'
    folder=ROOT/'public/maps'/(map_id+'-surfaces-v1')
    manifest=load(folder/'manifest.json')
    calibration=load(EVIDENCE/'calibration-proposals.json')['maps'][map_id]
    check(manifest['mapId']==map_id and manifest['version']==2 and manifest['format']=='deltaforce-map-surfaces','Wrong dataset identity')
    check(manifest['columns']==expected_size and manifest['rows']==expected_size,'Wrong expected dimensions')
    check(manifest['sourcePlatform']=='pc' and manifest['compatibleGameDataPlatforms']==['pc']
          and manifest['mobileGeometryParity']=='not-independently-verified'
          and manifest['sourceNote']=='PC原始静态模型参考高度；未独立核验手游几何。','Missing PC-only reference disclosure')
    source_hashes={label:digest(source/name) for label,name in [('assembly',assembly_name),('meshes',mesh_name),('terrain','terrain-heightfield.npz')]}
    for key,value in source_hashes.items():check(value==manifest['sourceHashes'][key],'Source hash mismatch '+key)
    assembly,meshes=load(source/assembly_name),load(source/mesh_name)
    check(not assembly['failures'] and not meshes['failures'],'Unresolved source extraction failures')
    plane,origin,size=registration(manifest,calibration)
    rng=np.random.default_rng(20261112+list(CASES).index(map_id))
    tiles=TileSet(folder,manifest)
    integrity=tiles.audit()
    print('TILE_QA',map_id,integrity['tiles'],'pass',flush=True)
    terrain=terrain_qa(source,tiles,plane,origin,rng)
    print('TERRAIN_QA',map_id,terrain['sampleCount'],terrain['errorsMeters']['max'],flush=True)
    models=model_qa(source,assembly,meshes,tiles,plane,origin,rng)
    report=dict(mapId=map_id,date='2026-11-12',status='pass' if models['status']=='pass' else 'fail',
                independentOfGenerator=True,generatorCodeImported=False,applicationOrSourceModified=False,
                dataset=str(folder),datasetManifestSha256=digest(folder/'manifest.json'),source=str(source),
                sourceHashesVerified=source_hashes,projection=dict(matrix=plane.tolist(),alignedOriginMeters=origin.tolist(),
                    exactExtentMeters=size.tolist(),integerCoverageMeters=[manifest['columns'],manifest['rows']],
                    metersPerMapUnit=manifest['metersPerMapUnit']),
                pcReferenceDisclosure=manifest['sourceNote'],mobileGeometryVerified=False,
                tileIntegrity=integrity,terrainIndependentComparison=terrain,modelIndependentComparison=models,
                caveats=['Sampling is static source geometry, not online collision or dynamic destruction.',
                         'Model QA verifies sampled rays, not completeness of every building/interior.',
                         'Unsuccessful ray candidates are disclosed and do not create artificial floors.',
                         'Source PC geometry is not independently verified against Android geometry.'],
                elapsedSeconds=round(time.monotonic()-started,3))
    output=EVIDENCE/map_id/'surface-validation.json'
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')
    print('SURFACE_QA_DONE',map_id,report['status'],output,flush=True)
    return report['status']=='pass'


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map',choices=list(CASES))
    args=parser.parse_args()
    ok=True
    for map_id in ([args.map] if args.map else CASES):
        try:ok=audit_one(map_id) and ok
        except Exception as error:
            output=EVIDENCE/map_id/'surface-validation.json'
            output.parent.mkdir(parents=True,exist_ok=True)
            output.write_text(json.dumps(dict(mapId=map_id,status='fail',errorType=type(error).__name__,
                              error=str(error),independentOfGenerator=True,applicationOrSourceModified=False),
                              ensure_ascii=False,indent=2)+'\n','utf-8')
            print('SURFACE_QA_FAILED',map_id,type(error).__name__,str(error),flush=True)
            ok=False
    raise SystemExit(0 if ok else 1)
