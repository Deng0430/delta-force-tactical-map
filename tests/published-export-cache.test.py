import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'apps/3d/scripts'))
from published_export_cache import RECEIPT, restore_published_exports


class PublishedExportCacheTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.candidate = self.root / 'candidate'
        self.final = self.root / 'exports'
        self.candidate.mkdir()
        self.final.mkdir()
        self.source = self.candidate / 'source-data/catalogue.json'
        self.source.parent.mkdir()
        self.source.write_bytes(b'original catalogue')
        (self.final / 'model.blend').write_bytes(b'published model')
        self.receipt = {'version': 1,
                        'inputs': [{'path': 'source-data/catalogue.json', 'sha256': self.sha(self.source)}],
                        'files': [{'name': 'model.blend', 'bytes': 15,
                                   'sha256': self.sha(self.final / 'model.blend')}]}
        self.save_receipt()

    @staticmethod
    def sha(file):
        return hashlib.sha256(file.read_bytes()).hexdigest()

    def save_receipt(self):
        (self.candidate / RECEIPT).write_text(json.dumps(self.receipt), encoding='utf-8')

    def test_lazy_restore_is_not_a_link_and_cannot_mutate_final(self):
        self.assertTrue(restore_published_exports(self.candidate, self.final))
        restored = self.candidate / 'exports/model.blend'
        self.assertFalse(restored.samefile(self.final / 'model.blend'))
        restored.write_bytes(b'new candidate')
        self.assertEqual((self.final / 'model.blend').read_bytes(), b'published model')

    def test_existing_candidate_is_not_replaced(self):
        (self.candidate / 'exports').mkdir()
        (self.candidate / 'exports/new.blend').write_bytes(b'work in progress')
        self.assertFalse(restore_published_exports(self.candidate, self.final))
        self.assertFalse((self.candidate / 'exports/model.blend').exists())

    def test_empty_exports_can_be_restored(self):
        (self.candidate / 'exports').mkdir()
        self.assertTrue(restore_published_exports(self.candidate, self.final))

    def test_missing_receipt_does_not_restore(self):
        (self.candidate / RECEIPT).unlink()
        self.assertFalse(restore_published_exports(self.candidate, self.final))
        self.assertFalse((self.candidate / 'exports').exists())

    def test_changed_source_requires_rebuild(self):
        self.source.write_bytes(b'updated catalogue')
        with self.assertRaisesRegex(ValueError, 'source changed'):
            restore_published_exports(self.candidate, self.final)
        self.assertFalse((self.candidate / 'exports').exists())

    def test_changed_final_same_size_fails_hash_without_partial_restore(self):
        (self.final / 'model.blend').write_bytes(b'modified model!')
        with self.assertRaisesRegex(ValueError, 'hash differs'):
            restore_published_exports(self.candidate, self.final)
        self.assertFalse((self.candidate / 'exports').exists())
        self.assertFalse(list(self.candidate.glob('.exports-restore-*')))

    def test_deleted_final_fails_without_partial_restore(self):
        (self.final / 'model.blend').unlink()
        with self.assertRaisesRegex(ValueError, 'Delivered model changed'):
            restore_published_exports(self.candidate, self.final)
        self.assertFalse((self.candidate / 'exports').exists())

    def test_path_traversal_is_rejected(self):
        self.receipt['files'][0]['name'] = '../outside.blend'
        self.save_receipt()
        with self.assertRaisesRegex(ValueError, 'Invalid export cache'):
            restore_published_exports(self.candidate, self.final)

    def test_linked_export_directory_is_rejected(self):
        # No symbolic-link privilege is needed: a junction uses the same guard.
        from unittest.mock import patch
        with patch('published_export_cache.linked', return_value=True):
            with self.assertRaisesRegex(ValueError, 'must not be linked'):
                restore_published_exports(self.candidate, self.final)


if __name__ == '__main__':
    unittest.main()
