"""Workspace paths and read-only compatibility for historical report labels."""
from workspace_paths import APP_3D, RESOURCE_COMPAT, resolve_recorded_path

PROJECT_ROOT=APP_3D
RESOURCES=RESOURCE_COMPAT


def legacy_path(value):
    """Resolve old report paths without rewriting or rehashing source reports."""
    return resolve_recorded_path(value)
