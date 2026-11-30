"""Small synthetic regression tests; no installed game data is used."""
import base64
import contextlib
import gzip
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('incremental', ROOT/'scripts/extend-map-surface-heights.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class BlueprintHeightUpdateTests(unittest.TestCase):
    def setUp(self):
        (ROOT/'tmp').mkdir(exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=ROOT/'tmp', prefix='test-height-update-')
        self.folder = Path(self.temporary.name)
        self.base, self.extra = self.folder/'base', self.folder/'extra'
        self.base.mkdir(); self.extra.mkdir()
        self.output = self.folder/'result'
        self.calibration = self.folder/'calibration.json'
        c = dict(tileUrl='/maps/example/{z}_{x}_{y}.webp', surfaceReferenceTileUrl='/maps/reference/{z}_{x}_{y}.webp',
                 worldCenterXYcm=[100, -100], worldExtentXYcm=[100, 100], mapUnitsXY=[256, 256])
        self.write(self.calibration, dict(maps=dict(ascent=c)))
        ground = np.zeros((3, 3), '<f4')
        offsets, heights = np.array([0, 1, 1, 1, 1], '<u4'), np.array([100], '<i4')
        raw = struct.pack('<4sHHII', b'MSF1', 2, 2, 1, 9)+ground.tobytes()+offsets.tobytes()+heights.tobytes()
        compressed = gzip.compress(raw, mtime=0)
        encoded = module.baker.encode_tile(compressed)
        (self.base/'0_0.json').write_bytes(encoded)
        self.manifest = dict(format='deltaforce-map-surfaces', version=2, tileEncoding='gzip-base64', mapId='ascent',
                             sourcePlatform='pc', tileUrl=c['tileUrl'], columns=2, rows=2, tileSize=64, stepMeters=1,
                             metersPerMapUnit=2/256, mapBounds=dict(west=0, east=256, north=0, south=-256),
                             sourceNote='PC原始静态模型参考高度；未独立核验手游几何。',
                             samplingOriginAlignedMeters=[0, 2], worldToMapPlaneFromBlender=[[1, 0], [0, 1]],
                             modelHeightQuantizationMeters=.01,
                             surfaceMergeToleranceMeters=.12, terrainMergeToleranceMeters=.15, maxSurfaceSlopeDegrees=70,
                             sourceHashes=dict(assembly='a'*64, meshes='b'*64, terrain='c'*64, supplements=[]),
                             statistics=dict(sourceInstances=1, sampledInstances=1, cellsWithModelSurfaces=1,
                                             modelSurfaceSamples=1, maxLayersAtCell=1, tileBytes=len(encoded), overflowCells=0),
                             tiles=[dict(x=0, y=0, file='0_0.json', bytes=len(encoded), compressedBytes=len(compressed),
                                         rawBytes=len(raw), rawSha256=hashlib.sha256(raw).hexdigest())])
        self.write(self.base/'manifest.json', self.manifest)
        np.savez_compressed(self.extra/'mesh.npz', vertices=np.array([[0, 0, 5], [2, 0, 5], [2, 2, 5], [0, 2, 5]]),
                            faces=np.array([[0, 1, 2], [0, 2, 3]], np.int32))
        self.meshes = dict(mapId='ascent', failures=[], meshes=[dict(id='roof', asset='/Game/Structures/Roof', geometry='mesh.npz',
                                                   buffer=dict(vertex_count=4, triangle_count=2), all_validated_lods=[dict(vertex_count=4)])])
        self.write(self.extra/'mesh-manifest.json', self.meshes)
        self.write(self.extra/'assembly-manifest.json', dict(mapId='ascent', source_platform='PC', failures=[], default_buildings_recovered=1,
                   instances=[dict(id='source-roof', asset='/Game/Structures/Roof', mesh_id='roof',
                                   render_role='source_geometry', matrix_blender=np.eye(4).tolist(), world_bounds=[[0, 0, 5], [2, 2, 5]])]))

    def tearDown(self):
        self.temporary.cleanup()

    def write(self, path, value):
        path.write_text(json.dumps(value, ensure_ascii=False), 'utf-8')

    def run_update(self, *extra):
        argv = ['update', '--map', 'ascent', '--base-pack', str(self.base), '--supplement', str(self.extra),
                '--output', str(self.output), '--calibration-file', str(self.calibration), *extra]
        with patch.object(sys, 'argv', argv), contextlib.redirect_stdout(io.StringIO()):
            module.main()
        return json.loads((self.output/'manifest.json').read_text('utf-8'))

    def test_adds_roof_without_losing_existing_surface_or_changing_terrain(self):
        result = self.run_update()
        w, h, ground, offsets, heights = module.decode_tile(self.output, result['tiles'][0], 2, 2, 64)
        self.assertEqual((w, h), (2, 2))
        self.assertTrue(np.array_equal(ground, np.zeros((3, 3), '<f4')))
        self.assertEqual(heights[offsets[0]:offsets[1]].tolist(), [500, 100])
        self.assertEqual(result['statistics']['modelSurfaceSamples'], 5)
        self.assertEqual(result['incrementalUpdate']['changedCells'], 4)
        self.assertEqual(result['incrementalUpdate']['baseManifestSha256'], module.baker.sha256(self.base/'manifest.json'))

    def test_wrong_hash_is_rejected_before_output_publication(self):
        self.manifest['tiles'][0]['rawSha256'] = '0'*64
        self.write(self.base/'manifest.json', self.manifest)
        with self.assertRaisesRegex(ValueError, 'checksum'):
            self.run_update()
        self.assertFalse(self.output.exists())

    def test_wrong_map_or_calibration_is_rejected(self):
        self.manifest['metersPerMapUnit'] *= 2
        self.write(self.base/'manifest.json', self.manifest)
        with self.assertRaisesRegex(ValueError, 'calibration'):
            self.run_update()

    def test_preview_lod_cannot_be_used_as_measurement_source(self):
        self.meshes['meshes'][0]['all_validated_lods'].append(dict(vertex_count=8))
        self.write(self.extra/'mesh-manifest.json', self.meshes)
        with self.assertRaisesRegex(ValueError, 'highest-source'):
            self.run_update()

    def test_other_map_supplement_cannot_be_added(self):
        self.meshes['mapId'] = 'stormeye'
        self.write(self.extra/'mesh-manifest.json', self.meshes)
        with self.assertRaisesRegex(ValueError, 'wrong map'):
            self.run_update()

    def test_layer_overflow_cannot_silently_drop_a_surface(self):
        with self.assertRaisesRegex(ValueError, 'capacity'):
            self.run_update('--max-layers', '1')
        self.assertFalse(self.output.exists())

    def test_wrong_declared_bounds_cannot_silently_skip_a_real_roof(self):
        path = self.extra/'assembly-manifest.json'
        assembly = json.loads(path.read_text('utf-8'))
        assembly['instances'][0]['world_bounds'] = [[1000, 1000, 5], [1002, 1002, 5]]
        self.write(path, assembly)
        with self.assertRaisesRegex(ValueError, 'world bounds'):
            self.run_update()

    def test_claimed_highest_lod_must_match_actual_npz_geometry_count(self):
        self.meshes['meshes'][0].update(buffer=dict(vertex_count=8, triangle_count=2),
                                        all_validated_lods=[dict(vertex_count=8)])
        self.write(self.extra/'mesh-manifest.json', self.meshes)
        with self.assertRaisesRegex(ValueError, 'geometry count'):
            self.run_update()

    def test_identical_supplement_is_deduplicated(self):
        result = self.run_update('--supplement', str(self.extra))
        self.assertEqual(result['statistics']['modelSurfaceSamples'], 5)
        self.assertEqual(result['incrementalUpdate']['skipped']['duplicate_supplement'], 1)

    def test_adjacent_new_heights_cannot_chain_shift_an_existing_surface(self):
        vertices, faces = [], []
        for z in (1.11, 1.22, 1.33):
            start = len(vertices)
            vertices.extend([[0, 0, z], [2, 0, z], [2, 2, z], [0, 2, z]])
            faces.extend([[start, start+1, start+2], [start, start+2, start+3]])
        np.savez_compressed(self.extra/'mesh.npz', vertices=np.array(vertices), faces=np.array(faces, np.int32))
        self.meshes['meshes'][0].update(buffer=dict(vertex_count=12, triangle_count=6), all_validated_lods=[dict(vertex_count=12)])
        self.write(self.extra/'mesh-manifest.json', self.meshes)
        path = self.extra/'assembly-manifest.json'
        assembly = json.loads(path.read_text('utf-8'))
        assembly['instances'][0]['world_bounds'] = [[0, 0, 1.11], [2, 2, 1.33]]
        self.write(path, assembly)
        result = self.run_update()
        _, _, _, offsets, heights = module.decode_tile(self.output, result['tiles'][0], 2, 2, 64)
        self.assertEqual(heights[offsets[0]:offsets[1]].tolist(), [122, 100])
        self.assertTrue(result['incrementalUpdate']['baseEncodedSampleValuesPreserved'])

    def test_existing_output_is_never_overwritten(self):
        self.output.mkdir()
        with self.assertRaisesRegex(ValueError, 'immutable'):
            self.run_update()

    def test_reversed_tile_order_cannot_bypass_shared_terrain_seam_check(self):
        calibration = json.loads(self.calibration.read_text('utf-8'))
        calibration['maps']['ascent'].update(worldCenterXYcm=[3250, -3250], worldExtentXYcm=[3250, 3250])
        self.write(self.calibration, calibration)
        records = []
        for y in range(2):
            for x in range(2):
                w, h = (64 if x == 0 else 1), (64 if y == 0 else 1)
                ground = np.full((h+1, w+1), int(x == y == 1), '<f4')
                offsets = np.zeros(w*h+1, '<u4')
                raw = struct.pack('<4sHHII', b'MSF1', w, h, 0, ground.size)+ground.tobytes()+offsets.tobytes()
                compressed = gzip.compress(raw, mtime=0)
                encoded = module.baker.encode_tile(compressed)
                name = f'{x}_{y}.json'
                (self.base/name).write_bytes(encoded)
                records.append(dict(x=x, y=y, file=name, bytes=len(encoded), compressedBytes=len(compressed),
                                    rawBytes=len(raw), rawSha256=hashlib.sha256(raw).hexdigest()))
        self.manifest.update(columns=65, rows=65, metersPerMapUnit=65/256,
                             samplingOriginAlignedMeters=[0, 65], tiles=list(reversed(records)))
        self.write(self.base/'manifest.json', self.manifest)
        with self.assertRaisesRegex(ValueError, 'seam mismatch'):
            self.run_update()
        self.assertFalse(self.output.exists())


if __name__ == '__main__':
    unittest.main()
