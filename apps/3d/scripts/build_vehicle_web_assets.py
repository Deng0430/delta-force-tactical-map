"""Compact static source vehicle assemblies, loaded only after deployment."""
import base64
import gzip
import hashlib
import json
from pathlib import Path
import numpy as np
from PIL import Image
from prepare_pc_trench import extra_vertex_data

PROJECT = Path(__file__).resolve().parents[1]
EXISTING = PROJECT / 'resources/pc-1.101.37119.18/vehicles-and-game-ballistics'
EXTRA = PROJECT / 'resources/pc-1.101.37119.18/vehicle-web-sources'
OUTPUT = PROJECT / 'public/scene/vehicles'
ROTATION = np.array([[1,0,0], [0,0,1], [0,-1,0]], np.float64)


def read(path): return json.loads(path.read_text('utf-8'))
def write(path, data): path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')


def geometry(info):
    choices = info['all_validated_lods']
    under = [c for c in choices if 60 <= c['triangle_count'] <= 1800]
    selected = max(under, key=lambda c:c['triangle_count']) if under else min(choices, key=lambda c:c['triangle_count'])
    source = selected.get('file', info['buffer']['file'])
    data = (EXISTING / source).read_bytes()
    assert hashlib.sha256(data).hexdigest() == selected.get('sha256', info['buffer']['sha256'])
    vertices = np.frombuffer(data, '<f4', selected['vertex_count']*3, selected['vertex_offset']).reshape(-1,3).copy() * [.01,-.01,.01]
    faces = np.frombuffer(data, '<u4' if selected['index_stride']==4 else '<u2', selected['triangle_count']*3, selected['index_offset']).reshape(-1,3).copy()
    uv, normals = extra_vertex_data(data, selected)
    return vertices, faces, normals, uv


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    assembly = read(EXISTING / 'source-data/vehicle-assembly.json')
    extra = read(EXTRA / 'web-source-manifest.json')
    models = {m['id']:m for m in assembly['meshes'].values()}
    records = {}
    for key, vehicle in assembly['vehicles'].items():
        records[key] = [(item, models[item['mesh_id']], False) for item in vehicle['instances'] if item['render_role']=='source_geometry']
    for key, vehicle in extra['vehicles'].items():
        records[key] = [(item, extra['meshes'][item['asset']], True) for item in vehicle['parts']]
    recipes = read(EXISTING / 'material-data/portable-materials.json')['materials']
    definitions = read(EXISTING / 'material-data/mesh-material-slots.json')['meshes']
    skeletal = read(EXISTING / 'material-data/skeletal-material-slots.json')['meshes']
    image_cache, geometry_cache = {}, {}
    def colors(info, uv, name):
        lower = name.lower()
        base = [66,71,63] if any(k in lower for k in ('tire','wheel','track')) else [123,132,102]
        if 'glass' in lower: base = [78,103,110]
        result = np.tile(base, (len(uv),1)).astype('u1')
        binding = definitions.get(info.get('id'), skeletal.get(info.get('id'), {}))
        slots = binding.get('material_slots', [])
        if slots:
            ref = slots[0]['MaterialInterface'].split('.')[0]
            recipe = recipes.get(ref)
            if recipe and recipe.get('color_png'):
                relative = recipe['color_png']
                if relative not in image_cache: image_cache[relative] = np.asarray(Image.open(EXISTING/'material-data'/relative).convert('RGB').resize((256,256)))
                image = image_cache[relative]
                scale = recipe.get('uv_scale_offset', [1,1,0,0])
                coords = np.mod(uv * scale[:2] + scale[2:], 1)
                result = image[(coords[:,1]*256).astype(int)%256, (coords[:,0]*256).astype(int)%256]
        return result
    manifest = dict(version=1, sourcePlatform='PC', units='meters', forward='negative-z', vehicles={},
                    limitations=['Static source native LOD/reference pose; no animation or driving simulation.',
                                 'Two existing assemblies bake source color to vertices; additional assemblies use shared preview colors.',
                                 'Whole source LODs are used for the jet, scout/transport helicopter and attack boat.'])
    for key, parts in records.items():
        vertices, normals, indices, vertex_colors, evidence = [], [], [], [], []
        offset = 0
        for item, info, is_extra in parts:
            name = item['asset']
            cache_key = (name, is_extra)
            if cache_key not in geometry_cache:
                if is_extra:
                    arrays = np.load(EXTRA / info['file'], allow_pickle=False)
                    v, f, n = arrays['vertices'], arrays['faces'], arrays['normals']
                    uv = np.zeros((len(v),2))
                else: v, f, n, uv = geometry(info)
                canonical = np.sort(f,axis=1)
                valid = np.all(canonical[:,1:] != canonical[:,:-1], axis=1)
                _, first = np.unique(canonical[valid], axis=0, return_index=True)
                f = f[valid][np.sort(first)]
                used, remap = np.unique(f, return_inverse=True)
                v, n, uv, f = v[used], n[used] if len(n) else np.zeros_like(v[used]), uv[used], remap.reshape(-1,3)
                color = colors(info, uv, name) if not is_extra else np.tile([60,67,57] if any(k in name.lower() for k in ('tire','wheel','track')) else [123,132,102], (len(v),1)).astype('u1')
                geometry_cache[cache_key] = v, f, n, color
            v, f, n, color = geometry_cache[cache_key]
            matrix = np.asarray(item['matrix_blender'], np.float64)
            transformed = (v @ matrix[:3,:3].T + matrix[:3,3]) @ ROTATION.T
            normal = n @ np.linalg.inv(matrix[:3,:3]) @ ROTATION.T
            length = np.linalg.norm(normal,axis=1,keepdims=True)
            normal = normal / np.maximum(length,.0001)
            vertices.append(transformed); normals.append(normal); vertex_colors.append(color); indices.append(f + offset)
            offset += len(v)
            evidence.append(dict(asset=name, triangles=len(f), sourceComponent=item.get('component')))
        if not vertices:
            continue
        v = np.concatenate(vertices); n = np.concatenate(normals); f = np.concatenate(indices); c = np.concatenate(vertex_colors)
        # The original chassis origin stays at the marker; only ground clearance
        # is normalized so the lowest source wheel/track rests on the terrain.
        v[:,1] -= v[:,1].min()
        minimum, maximum = v.min(axis=0), v.max(axis=0)
        scale = np.maximum((maximum-minimum)/65535,1e-12)
        packed = np.rint((v-minimum)/scale).astype('<u2')
        decoded = packed*scale+minimum
        max_error = float(np.max(np.linalg.norm(decoded-v,axis=1)))
        assert max_error < .005
        binary = bytearray()
        def append(array):
            binary.extend(b'\0' * (-len(binary)%4)); at=len(binary); binary.extend(array.tobytes()); return at
        ranges = dict(positionOffset=append(packed), normalOffset=append(np.clip(np.rint(n*127),-127,127).astype('i1')),
                      colorOffset=append(c), indexOffset=append(f.astype('<u2' if len(v)<=65535 else '<u4')))
        payload = gzip.compress(binary, compresslevel=9, mtime=0)
        url = key + '.json'
        write(OUTPUT / url, dict(encoding='gzip-base64',rawBytes=len(binary),sha256=hashlib.sha256(binary).hexdigest(),data=base64.b64encode(payload).decode('ascii')))
        manifest['vehicles'][key] = dict(url=url, vertexCount=len(v), indexCount=f.size, indexType='uint16' if len(v)<=65535 else 'uint32',
            min=minimum.tolist(), scale=scale.tolist(), maxPositionErrorMeters=max_error, bounds=[minimum.tolist(),maximum.tolist()],
            triangles=len(f), bytes=(OUTPUT/url).stat().st_size, **ranges)
        write(OUTPUT/(key+'-evidence.json'), evidence)
    write(OUTPUT/'manifest.json',manifest)
    total = (OUTPUT/'manifest.json').stat().st_size + sum(v['bytes'] for v in manifest['vehicles'].values())
    assert total < 3 * 2**20, 'Vehicle library budget exceeded'
    write(OUTPUT/'build-report.json',dict(runtimeBytes=total,models=len(manifest['vehicles']), originalSourcesUnmodified=True,
            modelsBytes={k:v['bytes'] for k,v in manifest['vehicles'].items()}))
    print('VEHICLE_WEB_READY',len(manifest['vehicles']),'models',total,'bytes',flush=True)


if __name__=='__main__':main()
