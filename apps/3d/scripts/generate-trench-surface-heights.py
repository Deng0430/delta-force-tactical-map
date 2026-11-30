"""Bake tiled, multilayer surface heights from recovered map geometry.

Reads the 3D workspace without changing it. The app receives sampled heights,
not the full model, textures, or original game resources. No invented floors.
"""
from pathlib import Path as _WorkspacePath
import sys as _workspace_sys
_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))
from workspace_paths import APP_2D, APP_3D, CURATED, resource_path
import argparse
import base64
import collections
from functools import lru_cache
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import re
import struct
import sys
import tempfile
import time

sys.dont_write_bytecode = True
import numpy as np
from numba import njit

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path(str(resource_path('pc-1.101.37119.18/maps/trench/source-data')))
EXCLUDE = re.compile(r'/foliage/|/vegetation/|/plants/|/trees?/|/decal|/vfx/|/effects/|/sky/|'
                     r'/fog/|/fog_hd/|'
                     r'/window/|/fence/|/environment/vehicle/|grass|bush|tree_|cable|powerline|antenna|'
                     r'windblade|turbineblade|signboard|streetlight|lamp_', re.I)
DERAIL_EXCLUDE = re.compile(r'_far_|/far/|_fog|skybox|splinecollider', re.I)


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def encode_tile(compressed):
    """Serve gzip bytes inside JSON, avoiding download-manager archive capture."""
    envelope = {'format': 'deltaforce-map-surface-tile', 'version': 1,
                'encoding': 'gzip-base64', 'data': base64.b64encode(compressed).decode('ascii')}
    return (json.dumps(envelope, separators=(',', ':'))+'\n').encode('utf-8')


def repack_existing(existing, output):
    """Change transport only; verify and preserve every original height byte."""
    manifest = json.loads((existing/'manifest.json').read_text('utf-8'))
    if manifest.get('format') != 'deltaforce-map-surfaces' or manifest.get('version') != 1 or manifest.get('mapId') != 'trench':
        raise ValueError('Expected a version 1 Trench surface dataset')
    output.parent.mkdir(parents=True, exist_ok=True)
    tiles = []
    with tempfile.TemporaryDirectory(dir=output.parent, prefix='.trench-height-repack-') as temporary:
        staging = Path(temporary)/'data'
        staging.mkdir()
        for tile in manifest['tiles']:
            original = f"{tile['x']}_{tile['y']}.bin.gz"
            if tile['file'] != original:
                raise ValueError('Unexpected source tile path')
            compressed = (existing/original).read_bytes()
            raw = gzip.decompress(compressed)
            if len(raw) != tile['rawBytes'] or hashlib.sha256(raw).hexdigest() != tile['rawSha256']:
                raise ValueError('Original height tile checksum mismatch: '+original)
            filename = f"{tile['x']}_{tile['y']}.json"
            encoded = encode_tile(compressed)
            (staging/filename).write_bytes(encoded)
            tiles.append({**tile, 'file': filename, 'bytes': len(encoded), 'compressedBytes': len(compressed)})
        manifest.update(version=2, tileEncoding='gzip-base64', tiles=tiles)
        manifest['statistics']['tileBytes'] = sum(tile['bytes'] for tile in tiles)
        (staging/'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':'))+'\n', 'utf-8')
        os.rename(staging, output)
    print(json.dumps({'output': str(output), 'tiles': len(tiles), 'heightBytesUnchanged': True,
                      'tileBytes': manifest['statistics']['tileBytes']}, ensure_ascii=False), flush=True)


def sample_registered_terrain(dataset,plane,origin_x,origin_y,cols,rows):
    """Sample actual world-height after native map rotation and component Z scale."""
    transform=dataset['matrix_blender'].astype(np.float64)
    if np.max(np.abs(transform[:2,2]))>1e-12:
        raise ValueError('Tilted terrain requires an explicit ray/surface treatment')
    inverse=np.linalg.inv(transform[:2,:2]);xs,ys=dataset['x_m'],dataset['y_ue_m']
    if not(np.all(np.diff(xs)==1) and np.all(np.diff(ys)==1)):
        raise ValueError('Expected original 1m source height lattice')
    original=dataset['height_m'];ground=np.empty((rows+1,cols+1),'<f4');offset=None
    ax=origin_x+np.arange(cols+1,dtype=np.float64)[None,:]
    for start in range(0,rows+1,128):
        ay=origin_y-np.arange(start,min(rows+1,start+128),dtype=np.float64)[:,None]
        bx=plane[0,0]*ax+plane[1,0]*ay-transform[0,3]
        by=plane[0,1]*ax+plane[1,1]*ay-transform[1,3]
        lx=inverse[0,0]*bx+inverse[0,1]*by;ly=inverse[1,0]*bx+inverse[1,1]*by
        gx,gy=np.broadcast_arrays(lx-xs[0],-ly-ys[0])
        if gx.min()<0 or gy.min()<0 or gx.max()>=len(xs)-1 or gy.max()>=len(ys)-1:
            raise ValueError('Registered basemap grid exceeds recovered terrain; no artificial padding')
        xi,yi=np.floor(gx).astype(int),np.floor(gy).astype(int);fx,fy=gx-xi,gy-yi
        h=(original[yi,xi]*(1-fx)+original[yi,xi+1]*fx)*(1-fy)+(original[yi+1,xi]*(1-fx)+original[yi+1,xi+1]*fx)*fy
        world_z=transform[2,0]*lx+transform[2,1]*ly+transform[2,2]*h+transform[2,3]
        ground[start:start+len(world_z)]=world_z
        if offset is None:offset=[float(gx[0,0]%1),float(gy[0,0]%1)]
    return ground,offset


def derail_instances(assembly):
    """Adapt Derail's resolved mobile placements to the height baker's instance format."""
    for placement in assembly['placements']:
        mesh = assembly['mesh_definitions'][placement['mesh_id']]
        transform = np.asarray(placement['matrix_blender'], dtype=np.float64)
        minimum, maximum = np.array([mesh['bounds_min_cm'], mesh['bounds_max_cm']]) * (.01, -.01, .01)
        center = (minimum + maximum) / 2 @ transform[:3, :3].T + transform[:3, 3]
        half_extent = abs(maximum - minimum) / 2 @ abs(transform[:3, :3]).T
        decorative = placement['category'] == 'decal_mesh' or DERAIL_EXCLUDE.search(placement['asset'])
        yield {**placement, 'world_bounds': [center - half_extent, center + half_extent],
               'render_role': 'hidden_reference' if decorative else 'source_geometry'}


@njit(cache=False)
def rasterize(vertices, faces, handedness, origin_x, origin_y, spacing, ground, heights, counts, overflow,
              preserve_anchors=False):
    rows, cols, capacity = heights.shape
    accepted = 0
    slope_cosine = math.cos(math.radians(70))
    for face in faces:
        a, b, c = vertices[face[0]], vertices[face[1]], vertices[face[2]]
        ux, uy, uz = b[0]-a[0], b[1]-a[1], b[2]-a[2]
        vx, vy, vz = c[0]-a[0], c[1]-a[1], c[2]-a[2]
        nx, ny, nz = uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx
        length = math.sqrt(nx*nx + ny*ny + nz*nz)
        # Mirror instances change triangle winding, not the physical outward normal.
        if length < 1e-12 or handedness*nz < length*slope_cosine:
            continue
        x0, x1, x2 = (a[0]-origin_x)/spacing, (b[0]-origin_x)/spacing, (c[0]-origin_x)/spacing
        y0, y1, y2 = (origin_y-a[1])/spacing, (origin_y-b[1])/spacing, (origin_y-c[1])/spacing
        min_x, max_x = min(x0, x1, x2), max(x0, x1, x2)
        min_y, max_y = min(y0, y1, y2), max(y0, y1, y2)
        if max_x < 0 or min_x > cols or max_y < 0 or min_y > rows:
            continue
        left, right = max(0, int(math.ceil(min_x-.5))), min(cols-1, int(math.floor(max_x-.5)))
        top, bottom = max(0, int(math.ceil(min_y-.5))), min(rows-1, int(math.floor(max_y-.5)))
        denominator = (y1-y2)*(x0-x2) + (x2-x1)*(y0-y2)
        if abs(denominator) < 1e-12:
            continue
        for row in range(top, bottom+1):
            py = row + .5
            for col in range(left, right+1):
                px = col + .5
                wa = ((y1-y2)*(px-x2) + (x2-x1)*(py-y2))/denominator
                wb = ((y2-y0)*(px-x2) + (x0-x2)*(py-y2))/denominator
                wc = 1-wa-wb
                if wa < -1e-7 or wb < -1e-7 or wc < -1e-7:
                    continue
                z = wa*a[2] + wb*b[2] + wc*c[2]
                terrain = (ground[row,col]+ground[row+1,col]+ground[row,col+1]+ground[row+1,col+1])*.25
                if abs(z-terrain) < .15:
                    continue
                count = np.int64(counts[row,col])
                merged = False
                for index in range(count):
                    if abs(heights[row,col,index]-z) < .12:
                        if not preserve_anchors and z > heights[row,col,index]:
                            heights[row,col,index] = z
                            while index > 0 and heights[row,col,index] > heights[row,col,index-1]:
                                previous = heights[row,col,index-1]
                                heights[row,col,index-1] = heights[row,col,index]
                                heights[row,col,index] = previous
                                index -= 1
                        merged = True
                        break
                if merged:
                    continue
                if count == capacity:
                    overflow[row,col] = True
                    continue
                index = count
                while index > 0 and heights[row,col,index-1] < z:
                    heights[row,col,index] = heights[row,col,index-1]
                    index -= 1
                heights[row,col,index] = z
                counts[row,col] = count + 1
                accepted += 1
    return accepted


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map', choices=('trench','ember','ascent','flashpoint','stormeye','skyport','brokentrack'), default='trench', dest='map_id')
    parser.add_argument('--source', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--supplement', type=Path, action='append', default=[],
                        help='Additional verified mesh/assembly source directory, without replacing the original 3D data')
    parser.add_argument('--repack-existing', type=Path, help='Repack a v1 dataset without resampling the model')
    parser.add_argument('--max-layers', type=int, default=32)
    parser.add_argument('--calibration-file',type=Path)
    parser.add_argument('--mesh-manifest',default='mesh-manifest.json')
    parser.add_argument('--assembly-manifest',default='assembly-manifest.json')
    args = parser.parse_args()
    map_id=args.map_id
    is_derail = map_id == 'brokentrack'
    app_root = APP_2D if is_derail else ROOT
    model_keys={'ascent':'ascension','flashpoint':'threshold','stormeye':'navalbattle-height','skyport':'skyline'}
    registered_plane = is_derail or map_id in model_keys
    default_source=(resource_path('maps/derail') if is_derail else
                    ROOT/'resources/pc-1.101.37119.18/maps/skyline/height-source-data' if map_id=='skyport' else
                    ROOT/'resources/pc-1.101.37119.18/maps'/model_keys[map_id]/'source-data' if map_id in model_keys else
                    SOURCE if map_id=='trench' else ROOT/'source/手游提取资源/烬区/高度数据/source-data')
    default_output=app_root/'public/maps'/('trench-surfaces-v4' if map_id=='trench' else map_id+'-surfaces-v1')
    source, output = (args.source or default_source).resolve(), (args.output or default_output).resolve()
    if output.exists():
        raise FileExistsError('Generated versions are immutable; choose a new output directory: '+str(output))
    if not any(output.is_relative_to(base) and output != base for base in (app_root/'public/maps', app_root/'tmp')):
        raise ValueError('Output must be a child of this workspace public/maps or tmp directory')
    if args.repack_existing:
        if map_id!='trench':
            raise ValueError('Legacy repacking applies only to the original Trench v1 dataset')
        repack_existing(args.repack_existing.resolve(), output)
        return
    if not 1 <= args.max_layers <= 128:
        raise ValueError('Layer capacity must be between 1 and 128')
    calibration_file = args.calibration_file or app_root/'src/config/mapMetricCalibration.json'
    calibration = json.loads(calibration_file.read_text('utf-8'))['maps'][map_id]
    if is_derail:
        detail = source/'detail-data'
        assembly_path = detail/args.assembly_manifest
        terrain_path = source/'source-data/terrain-heightfield.npz'
        assembly = json.loads(assembly_path.read_text('utf-8'))
        if assembly['map'] != 'derail' or assembly['source_failures']:
            raise ValueError('Incomplete or unexpected Derail source geometry/placements')
        source_paths = {'assembly': assembly_path, 'terrain': terrain_path}
        source_platform = 'mobile'
        datasets = [(detail, {'instances': list(derail_instances(assembly))}, assembly['mesh_definitions'])]
    else:
        assembly_path, mesh_path, terrain_path = (source/name for name in
            (args.assembly_manifest, args.mesh_manifest, 'terrain-heightfield.npz'))
        assembly = json.loads(assembly_path.read_text('utf-8'))
        meshes = json.loads(mesh_path.read_text('utf-8'))
        if assembly['failures'] or meshes['failures']:
            raise ValueError('Incomplete source geometry/placements')
        if assembly.get('mapId',map_id)!=map_id or meshes.get('mapId',map_id)!=map_id:
            raise ValueError('Source manifests belong to another map')
        source_paths = {'assembly': assembly_path, 'meshes': mesh_path, 'terrain': terrain_path}
        source_platform = assembly.get('source_platform','PC').lower()
        datasets = [(source, assembly, {mesh['id']: mesh for mesh in meshes['meshes']})]
    expected_source=calibration.get('surfaceSourceHashes')
    if map_id=='skyport' and not expected_source:
        raise ValueError('Skyport requires independently registered Dday/Skyline source hashes')
    source_hashes = {name: sha256(path) for name, path in source_paths.items()}
    if expected_source and expected_source != source_hashes:
        raise ValueError('Source geometry/world differs from the independently calibrated map source')
    supplement_hashes = []
    for directory in args.supplement:
        directory = directory.resolve()
        extra_assembly_path, extra_mesh_path = directory/'assembly-manifest.json', directory/'mesh-manifest.json'
        extra_assembly = json.loads(extra_assembly_path.read_text('utf-8'))
        extra_meshes = json.loads(extra_mesh_path.read_text('utf-8'))
        if (extra_assembly['failures'] or extra_meshes['failures'] or extra_assembly.get('source_platform','').lower()!=source_platform
            or extra_assembly.get('mapId',map_id)!=map_id or extra_meshes.get('mapId',map_id)!=map_id):
            raise ValueError('Incomplete or unexpected supplemental source geometry')
        datasets.append((directory, extra_assembly, {mesh['id']:mesh for mesh in extra_meshes['meshes']}))
        supplement_hashes.append({'assembly': sha256(extra_assembly_path), 'meshes': sha256(extra_mesh_path),
                                  'sourceInstances':len(extra_assembly['instances']),
                                  'recoveredStructureInstances':extra_assembly.get('structure_instances_recovered',0)})
    cx, cy = calibration['worldCenterXYcm']
    ex, ey = calibration['worldExtentXYcm']
    spacing = 1.0
    plane=np.asarray(calibration.get('worldToMapPlaneFromBlender',[[1,0],[0,1]]),np.float64)
    if not np.array_equal(plane@plane.T,np.eye(2)) or np.linalg.det(plane)!=1:
        raise ValueError('Only verified axis-aligned native rotations are supported')
    center=plane@np.array([cx/100,-cy/100]);size_m=np.abs(plane)@np.array([ex*2/100,ey*2/100])
    origin_x,origin_y=center[0]-size_m[0]/2,center[1]+size_m[1]/2
    cols,rows=map(math.ceil,size_m)
    map_units=calibration.get('mapUnitsXY',[256,256]);metres_xy=size_m/np.asarray(map_units)
    if not np.allclose(metres_xy,metres_xy[0],atol=1e-10):raise ValueError('Nonuniform map scale')
    metres_per_unit=float(metres_xy[0])
    full_cols,full_rows=cols,rows
    full_origin=[origin_x,origin_y]
    window=calibration.get('surfaceSampleWindowGrid',dict(left=0,top=0,right=cols,bottom=rows))
    if (set(window)!=set(('left','top','right','bottom')) or
        not all(type(value) is int for value in window.values()) or
        not 0<=window['left']<window['right']<=full_cols or
        not 0<=window['top']<window['bottom']<=full_rows):
        raise ValueError('Invalid calibrated source-height grid window')
    origin_x+=window['left']*spacing;origin_y-=window['top']*spacing
    cols=window['right']-window['left'];rows=window['bottom']-window['top']
    map_bounds=dict(west=window['left']*spacing/metres_per_unit,
                    east=min(size_m[0],window['right']*spacing)/metres_per_unit,
                    north=-window['top']*spacing/metres_per_unit,
                    south=-min(size_m[1],window['bottom']*spacing)/metres_per_unit)
    with np.load(terrain_path, allow_pickle=False) as dataset:
        if registered_plane:
            ground,terrain_offset=sample_registered_terrain(dataset,plane,origin_x,origin_y,cols,rows)
        elif not np.array_equal(dataset['matrix_blender'], np.eye(4)):
            raise ValueError('Source terrain component transform changed; explicit registration required')
        if not registered_plane:
          xs, ys = dataset['x_m'], dataset['y_ue_m']
          x_indices = origin_x + np.arange(cols+1) - xs[0]
          y_indices = -origin_y + np.arange(rows+1) - ys[0]
          if not (np.all(np.diff(xs)==1) and np.all(np.diff(ys)==1)):
              raise ValueError('Expected the recovered original 1m terrain lattice')
          if min(x_indices) < 0 or max(x_indices) >= len(xs) or min(y_indices) < 0 or max(y_indices) >= len(ys):
              raise ValueError('Basemap extends outside recovered terrain')
          terrain_offset=[float(x_indices[0]%1),float(y_indices[0]%1)]
          if np.all(x_indices==np.rint(x_indices)) and np.all(y_indices==np.rint(y_indices)):
              ground = dataset['height_m'][np.ix_(y_indices.astype(int), x_indices.astype(int))].astype('<f4')
          else:
            # Cracked's basemap starts 0.8m / 0.8m into its terrain lattice.
            # Interpolate genuine source heights, rather than shifting the map,
            # snapping models or substituting a flat ground plane.
            xi,yi=np.floor(x_indices).astype(int),np.floor(y_indices).astype(int)
            if xi.max()+1>=len(xs) or yi.max()+1>=len(ys):
                raise ValueError('Terrain interpolation needs samples outside recovered coverage')
            fx,fy=x_indices-xi,y_indices-yi
            original=dataset['height_m']
            a,b=original[np.ix_(yi,xi)],original[np.ix_(yi,xi+1)]
            c,d=original[np.ix_(yi+1,xi)],original[np.ix_(yi+1,xi+1)]
            ground=((a*(1-fx)+b*fx)*(1-fy[:,None])+(c*(1-fx)+d*fx)*fy[:,None]).astype('<f4')
    if not np.isfinite(ground).all():
        raise ValueError('Missing terrain is not replaced with zero')
    heights = np.full((rows, cols, args.max_layers), np.nan, np.float32)
    counts = np.zeros((rows, cols), np.uint16)
    overflow = np.zeros((rows, cols), bool)
    skipped = collections.Counter()
    chosen = []
    seen = set()
    for source_index, (_, dataset_assembly, _) in enumerate(datasets):
        for item in dataset_assembly['instances']:
            if item['render_role'] != 'source_geometry':
                skipped['hidden_reference'] += 1
                continue
            if EXCLUDE.search(item['asset']):
                skipped['vegetation_thin_or_decorative_asset'] += 1
                continue
            low, high = item['world_bounds']
            if registered_plane:
                corners=np.array([[x,y] for x in (low[0],high[0]) for y in (low[1],high[1])])@plane.T
                low=[*corners.min(axis=0),low[2]];high=[*corners.max(axis=0),high[2]]
            if high[0] < origin_x or low[0] > origin_x+cols or high[1] < origin_y-rows or low[1] > origin_y:
                skipped['outside_basemap'] += 1
                continue
            identity = (item['mesh_id'], tuple(np.round(np.asarray(item['matrix_blender']).ravel(),5)))
            if identity in seen:
                skipped['same_asset_same_transform'] += 1
                continue
            seen.add(identity)
            chosen.append((source_index,item))

    @lru_cache(maxsize=48)
    def geometry(source_index, mesh_id):
        directory, _, by_mesh = datasets[source_index]
        path = directory / by_mesh[mesh_id]['geometry'].replace('\\', '/')
        with np.load(path, allow_pickle=False) as dataset:
            return dataset['vertices'].astype(np.float64), dataset['faces'].astype(np.int32)

    start_time = time.monotonic()
    for number, (source_index,item) in enumerate(sorted(chosen, key=lambda entry: (entry[0],entry[1]['mesh_id'],entry[1]['id'])), 1):
        vertices, faces = geometry(source_index,item['mesh_id'])
        matrix = np.asarray(item['matrix_blender'], np.float64)
        world = np.ascontiguousarray(vertices @ matrix[:3,:3].T + matrix[:3,3])
        if registered_plane:world[:,:2]=world[:,:2]@plane.T
        handedness = 1.0 if np.linalg.det(matrix[:3,:3]) > 0 else -1.0
        if is_derail and source_index == 0:
            # The mobile mesh export reflects Y into Blender but retains the UE index order.
            handedness *= -1.0
        rasterize(world, faces, handedness, origin_x, origin_y, spacing, ground, heights, counts, overflow)
        if number % 200 == 0 or number == len(chosen):
            print(json.dumps({'instances': number, 'total': len(chosen), 'seconds': round(time.monotonic()-start_time, 1)}, ensure_ascii=False), flush=True)
    if overflow.any():
        raise ValueError(f'{int(overflow.sum())} cells exceed capacity; increase --max-layers instead of dropping surfaces')

    output.parent.mkdir(parents=True, exist_ok=True)
    tiles = []
    tile_size = 64
    with tempfile.TemporaryDirectory(dir=output.parent, prefix='.trench-height-bake-') as temporary:
        staging = Path(temporary)/'data'
        staging.mkdir()
        for tile_y, row in enumerate(range(0, rows, tile_size)):
            for tile_x, col in enumerate(range(0, cols, tile_size)):
                h, w = min(tile_size, rows-row), min(tile_size, cols-col)
                tile_counts = counts[row:row+h,col:col+w]
                offsets = np.r_[0, np.cumsum(tile_counts.ravel(), dtype=np.uint32)].astype('<u4')
                tile_heights = heights[row:row+h,col:col+w]
                valid = np.arange(args.max_layers)[None,None,:] < tile_counts[:,:,None]
                z_cm = np.rint(tile_heights[valid]*100).astype('<i4')
                terrain = ground[row:row+h+1,col:col+w+1].astype('<f4')
                raw = struct.pack('<4sHHII', b'MSF1', w, h, len(z_cm), terrain.size)
                raw += terrain.tobytes() + offsets.tobytes() + z_cm.tobytes()
                compressed = gzip.compress(raw, compresslevel=9, mtime=0)
                filename = f'{tile_x}_{tile_y}.json'
                encoded = encode_tile(compressed)
                (staging/filename).write_bytes(encoded)
                tiles.append({'x': tile_x, 'y': tile_y, 'file': filename, 'bytes': len(encoded), 'compressedBytes': len(compressed),
                              'rawBytes': len(raw), 'rawSha256': hashlib.sha256(raw).hexdigest()})
        manifest = {
            'format': 'deltaforce-map-surfaces', 'version': 2, 'tileEncoding': 'gzip-base64', 'mapId': map_id,
            'sourcePlatform': source_platform, 'compatibleGameDataPlatforms': [source_platform] if registered_plane else ['pc', 'mobile'],
            'mobileGeometryParity': 'source' if source_platform=='mobile' else 'not-independently-verified' if map_id in model_keys else 'user-confirmed',
            'pcGeometryParity': 'source' if source_platform=='pc' else 'not-independently-verified' if is_derail else 'user-confirmed',
            'baseline': 'static initial source geometry, not dynamic destruction or runtime collision',
            'tileUrl': calibration['tileUrl'], 'mapBounds': map_bounds,
            'fullMapBounds': {'west':0,'east':map_units[0],'north':0,'south':-map_units[1]},
            'fullMapGridShape': [full_cols,full_rows], 'sourceSampleWindowGrid': window,
            'fullSamplingOriginAlignedMeters': full_origin,
            'partialTerrainCoverage': cols!=full_cols or rows!=full_rows,
            'metersPerMapUnit': metres_per_unit, 'stepMeters': spacing, 'columns': cols, 'rows': rows, 'tileSize': tile_size,
            'worldOriginBlenderMeters': (plane.T@np.array([origin_x,origin_y])).tolist(),
            'samplingOriginAlignedMeters': [origin_x, origin_y],
            'worldToMapPlaneFromBlender':plane.tolist(),
            'coordinateSystem': 'map-aligned world metres; apply worldToMapPlaneFromBlender to Blender XY; world Z retained with original terrain scale',
            'sourceNote': calibration.get('sourceNote',
                'PC原始静态模型参考高度；未独立核验手游几何。 仅覆盖原生地形有效范围，边缘保留水平测距。' if map_id=='skyport' else
                'PC原始静态模型参考高度；未独立核验手游几何。' if map_id in model_keys else ''),
            'terrainSampling': 'bilinear from original 1m samples',
            'terrainLatticeOffsetMeters':terrain_offset,
            'modelSampling': '1m cell-centre vertical triangle intersections, not exact collision at every pixel',
            'modelHeightQuantizationMeters': .01, 'surfaceMergeToleranceMeters': .12,
            'terrainMergeToleranceMeters': .15, 'maxSurfaceSlopeDegrees': 70,
            'terrainHolesApplied': False,
            'caveats': ['Missing interior floors are not invented.', 'Tunnel openings/terrain holes are not reconstructed.',
                        'Near surface edges, use the height selector or manual ground-relative offset.',
                        'A model surface is not proof of walkability, visibility or collision.'],
            'sourceHashes': {**source_hashes, 'supplements': supplement_hashes},
            'statistics': {'sourceInstances': sum(len(dataset[1]['instances']) for dataset in datasets), 'sampledInstances': len(chosen),
                           'skipped': dict(skipped), 'cellsWithModelSurfaces': int(np.count_nonzero(counts)),
                           'modelSurfaceSamples': int(counts.sum()), 'maxLayersAtCell': int(counts.max()),
                           'overflowCells': 0, 'tileBytes': sum(tile['bytes'] for tile in tiles)},
            'tiles': tiles,
        }
        (staging/'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':'))+'\n', 'utf-8')
        os.rename(staging, output)
    print(json.dumps({'output': str(output), **manifest['statistics']}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
