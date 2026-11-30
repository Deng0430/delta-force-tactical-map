import importlib.util
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/python'))
from deltaforce_paths import APP_2D, APP_3D, CURATED, RESOURCE_ROOT, resource_path, resolve_recorded_path

class WorkspacePathsTests(unittest.TestCase):
    def test_new_app_locations(self):
        self.assertEqual(APP_2D, ROOT / 'apps/2d')
        self.assertEqual(APP_3D, ROOT / 'apps/3d')

    def test_resource_categories(self):
        self.assertEqual(resource_path('pc-1.101.37119.18/maps/trench'), RESOURCE_ROOT / 'pc/1.101.37119.18/maps/trench')
        self.assertEqual(resource_path('maps/derail'), RESOURCE_ROOT / 'mobile/map-models/derail')
        self.assertEqual(resource_path('backup-20261109111225/plain-chunk82'), RESOURCE_ROOT / 'mobile/backup-20261109111225/plain-chunk82')
        self.assertEqual(resource_path('tools/ooz'), RESOURCE_ROOT / 'tools/ooz')
        self.assertEqual(resource_path('cracked-ground-work'), RESOURCE_ROOT / 'legacy-3d/cracked-ground-work')

    def test_legacy_labels_without_legacy_directories(self):
        self.assertEqual(resolve_recorded_path(r'D:\Programming\map-tool-3D\scripts'), APP_3D / 'scripts')
        self.assertEqual(resolve_recorded_path('D:/Programming/map-tools/source/README.md'), CURATED / 'README.md')
        self.assertEqual(resolve_recorded_path('D:/Programming/map-tools/src/App.tsx'), APP_2D / 'src/App.tsx')
        self.assertEqual(resolve_recorded_path('android-static-analysis/maps/derail'), resource_path('maps/derail'))
        self.assertEqual(resolve_recorded_path('android-static-analysis'), resource_path())

    def test_no_parent_traversal_in_resource_lookup(self):
        for value in ['../other', 'maps/../../outside', 'D:/outside']:
            with self.assertRaises(ValueError):
                resource_path(value)

if __name__ == '__main__':
    unittest.main()
