"""Negative tests for wrong-world inputs; never opens installed game resources."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class SourceGuards(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT/'tmp', prefix='skyport-source-guards-')
        self.folder = Path(self.temp.name)
        self.source = self.folder/'source'; self.source.mkdir()
        self.assembly = dict(mapId='skyport', source_platform='PC', instances=[], failures=[])
        self.meshes = dict(mapId='skyport', source_platform='PC', meshes=[], failures=[])
        self.write(self.source/'assembly-manifest.json', self.assembly)
        self.write(self.source/'mesh-manifest.json', self.meshes)
        (self.source/'terrain-heightfield.npz').write_bytes(b'not-loaded-by-negative-tests')
        self.expected = {key: hashlib.sha256((self.source/name).read_bytes()).hexdigest() for key, name in
                         [('assembly', 'assembly-manifest.json'), ('meshes', 'mesh-manifest.json'), ('terrain', 'terrain-heightfield.npz')]}
        self.config = dict(maps=dict(skyport=dict(surfaceSourceHashes=self.expected)))

    def tearDown(self):
        self.temp.cleanup()

    @staticmethod
    def write(path, value):
        path.write_text(json.dumps(value), 'utf-8')

    def reject(self, message, supplement=None):
        calibration = self.folder/'calibration.json'
        self.write(calibration, self.config)
        command = [sys.executable, '-B', str(ROOT/'scripts/generate-trench-surface-heights.py'), '--map', 'skyport',
                   '--source', str(self.source), '--calibration-file', str(calibration), '--output', str(self.folder/'result')]
        if supplement:
            command.extend(['--supplement', str(supplement)])
        result = subprocess.run(command, capture_output=True, text=True, encoding='utf-8', timeout=30)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(message, result.stderr)
        self.assertFalse((self.folder/'result').exists())

    def test_source_claiming_another_map_is_rejected(self):
        self.assembly['mapId'] = 'ascent'
        self.write(self.source/'assembly-manifest.json', self.assembly)
        self.reject('Source manifests belong to another map')

    def test_same_map_label_without_registered_world_hashes_is_rejected(self):
        self.config['maps']['skyport']['surfaceSourceHashes']['meshes'] = '0'*64
        self.reject('Source geometry/world differs from the independently calibrated map source')

    def test_missing_skyport_identity_proof_is_rejected(self):
        self.config['maps']['skyport'].pop('surfaceSourceHashes')
        self.reject('Skyport requires independently registered Dday/Skyline source hashes')

    def test_supplement_from_another_map_is_rejected(self):
        supplement = self.folder/'supplement'; supplement.mkdir()
        self.write(supplement/'assembly-manifest.json', dict(mapId='ascent', source_platform='PC', instances=[], failures=[]))
        self.write(supplement/'mesh-manifest.json', dict(mapId='ascent', source_platform='PC', meshes=[], failures=[]))
        self.reject('Incomplete or unexpected supplemental source geometry', supplement)


if __name__ == '__main__':
    unittest.main()
