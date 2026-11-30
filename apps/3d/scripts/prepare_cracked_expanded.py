"""Rescan plaintext buffers, including the previously rejected layout value 2.

Writes a new v2 library; never changes v1 geometry or encrypted source records.
"""
import collections
import hashlib
import json
from pathlib import Path

import numpy as np

from probe_static_mesh_buffers import SIGNATURE, read_buffer

BASE = Path(__file__).resolve().parents[1]
SOURCE = BASE / 'resources' / 'backup-20261109111225' / 'plain-chunk82'
OUT = BASE / 'resources' / 'exports-cracked-detailed-v2'


def main():
    (OUT / 'geometry').mkdir(parents=True, exist_ok=True)
    buffers, errors = [], collections.Counter()
    files = sorted(SOURCE.glob('record-*.bin'))
    for path in files:
        # Architectural batches and HLOD are in these bounded ranges.
        record = int(path.name.split('-')[1])
        if record > 13236:
            continue
        data = path.read_bytes()
        accepted = []
        for match in SIGNATURE.finditer(data):
            try:
                result = read_buffer(data, match.start(), allow_extended_layout=True)
                result['source'] = path.name
                accepted.append(result)
            except ValueError as error:
                errors[str(error)] += 1
        if not accepted:
            continue
        buffer = max(accepted, key=lambda r: r['vertex_count'])
        vertices = np.frombuffer(data, dtype='<f4', offset=buffer['vertex_offset'], count=buffer['vertex_count']*3).reshape(-1,3).copy()
        faces = np.frombuffer(data, dtype='<u4' if buffer['index_stride']==4 else '<u2',
                              offset=buffer['index_offset'],count=buffer['triangle_count']*3).reshape(-1,3).astype(np.uint32)
        digest = hashlib.sha256(vertices.tobytes()+faces.tobytes()).hexdigest()
        vertices *= np.array([.01,-.01,.01],dtype=np.float32)
        faces = faces[:,[0,2,1]]
        record_id = path.stem
        np.savez_compressed(OUT / 'geometry' / (record_id+'.npz'),vertices=vertices,faces=faces)
        buffers.append({**buffer,'id':record_id,'geometry':'geometry/'+record_id+'.npz',
                        'geometry_sha256':digest,'bounds_min_m':vertices.min(axis=0).tolist(),
                        'bounds_max_m':vertices.max(axis=0).tolist(),
                        'vertex_layout_field':buffer['drop_normals'],'lod_buffers_in_record':len(accepted)})
    report = {'meshes':buffers,'buffers_by_layout':dict(collections.Counter(b['vertex_layout_field'] for b in buffers)),
              'source_records':len(buffers),'rejected_candidates':dict(errors),
              'note':'One largest validated buffer per source record, not one unique asset. Layout field 2 is structurally validated, not assumed boolean.'}
    (OUT/'mesh-manifest.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps({k:v for k,v in report.items() if k!='meshes'},indent=2),flush=True)


if __name__=='__main__':
    main()
