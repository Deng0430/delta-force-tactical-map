"""Import shared tooling paths without requiring the deprecated project directories."""
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts/python'))
from deltaforce_paths import APP_2D, APP_3D, WORKSPACE_ROOT, RESOURCE_ROOT, CURATED, RESOURCE_COMPAT, PYTHON_ENV, resource_path, resolve_recorded_path
