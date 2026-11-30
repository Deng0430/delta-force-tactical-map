import hashlib
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts/python'))
from deduplicate_immutable_resources import apply_group, checked_path, is_original, prepare, readonly


class ImmutableResourceDedupTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.addCleanup(self.cleanup)
        self.paths = ['pc/raw/a/asset.uexp', 'curated/raw/b/asset.uexp']
        for relative in self.paths:
            file = self.root / relative
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(b'identical original')
        self.audit = {'duplicateGroups': [{'sha256': hashlib.sha256(b'identical original').hexdigest(),
                                          'bytesEach': 18, 'paths': self.paths}]}

    def cleanup(self):
        for file in self.root.rglob('*'):
            if file.is_file():
                file.chmod(stat.S_IREAD | stat.S_IWRITE)
        self.temporary.cleanup()

    def test_writable_and_generated_files_are_excluded(self):
        for file in ['source-data/assembly-manifest.json', 'material-data/texture.png',
                     'source-data/mesh.npz', 'exports/model.blend', 'config/data.ts', 'geometry/buffer.bin']:
            self.assertFalse(is_original(file), file)
        self.assertTrue(is_original('pc/raw/id/asset.uexp'))
        self.assertTrue(is_original('mobile/plain-main/record.bin'))

    def test_content_paths_and_readonly_guard_preserved(self):
        group = prepare(self.root, self.audit)[0]
        operations = []
        self.assertEqual(apply_group(self.root, group, operations.append), 1)
        first, second = [self.root / p for p in self.paths]
        self.assertTrue(first.samefile(second))
        self.assertEqual(first.read_bytes(), b'identical original')
        self.assertTrue(readonly(first))
        self.assertTrue(readonly(second))
        self.assertEqual(len(operations), 1)

    def test_same_size_but_different_content_rejected(self):
        (self.root / self.paths[1]).write_bytes(b'different original')
        with self.assertRaisesRegex(ValueError, 'audited hash'):
            prepare(self.root, self.audit)

    def test_changed_target_after_planning_is_not_removed(self):
        group = prepare(self.root, self.audit)[0]
        target = self.root / group['duplicates'][0]['path']
        target.write_bytes(b'new distinct data!')
        with self.assertRaisesRegex(ValueError, 'changed deduplication target'):
            apply_group(self.root, group, lambda _: None)
        self.assertEqual(target.read_bytes(), b'new distinct data!')

    def test_replace_failure_keeps_original_and_removes_staging_link(self):
        group = prepare(self.root, self.audit)[0]
        with patch('deduplicate_immutable_resources.os.replace', side_effect=OSError('simulated lock')):
            with self.assertRaises(OSError):
                apply_group(self.root, group, lambda _: None)
        self.assertFalse((self.root / self.paths[0]).samefile(self.root / self.paths[1]))
        self.assertFalse(list(self.root.rglob('*.dedup-*')))
        for relative in self.paths:
            self.assertEqual((self.root / relative).read_bytes(), b'identical original')

    def test_traversal_and_absolute_paths_rejected(self):
        for relative in ['../other', '/outside', 'D:/outside', 'pc/raw/../../data']:
            with self.assertRaises(ValueError):
                checked_path(self.root, relative)

    def test_existing_hardlinks_are_not_processed_again(self):
        group = prepare(self.root, self.audit)[0]
        apply_group(self.root, group, lambda _: None)
        self.assertFalse(prepare(self.root, self.audit))


if __name__ == '__main__':
    unittest.main()
