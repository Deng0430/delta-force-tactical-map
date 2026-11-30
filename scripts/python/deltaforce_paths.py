"""Canonical workspace/resource paths; legacy strings are accepted only as read-only evidence labels."""
import os
import json
from pathlib import Path
import re

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
APP_2D = WORKSPACE_ROOT / 'apps/2d'
APP_3D = WORKSPACE_ROOT / 'apps/3d'
RESOURCE_ROOT = Path(os.environ.get('DELTAFORCE_RESOURCES_DIR', WORKSPACE_ROOT.parent / 'delta-force-resources')).resolve()
CURATED = RESOURCE_ROOT / 'curated'
RESOURCE_COMPAT = RESOURCE_ROOT / 'compat/3d-resources'
_runtime_file = WORKSPACE_ROOT / 'tools/python/runtime.local.json'
_runtime = json.loads(_runtime_file.read_text(encoding='utf-8-sig')) if _runtime_file.is_file() else {}
PYTHON_ENV = Path(os.environ.get('DELTAFORCE_PYTHON_ENV', _runtime.get('prefix', APP_3D / '.venv')))
if not PYTHON_ENV.is_absolute():
    PYTHON_ENV = WORKSPACE_ROOT / PYTHON_ENV
PYTHON_ENV = PYTHON_ENV.resolve()
PYTHON_KIND = 'conda' if (PYTHON_ENV / 'conda-meta/history').is_file() else 'venv'
if not os.environ.get('DELTAFORCE_PYTHON_ENV') and _runtime.get('kind') and _runtime['kind'] != PYTHON_KIND:
    raise RuntimeError('Configured Python environment is missing or has the wrong type; check tools/python/runtime.local.json')
_conda_base = os.environ.get('DELTAFORCE_CONDA_BASE_PREFIX') or _runtime.get('basePrefix') or os.environ.get('CONDA_ROOT')
CONDA_BASE = Path(_conda_base).resolve() if _conda_base else None

def resource_path(relative=''):
    """Map the recorded 3D resource layout to its canonical, external location."""
    parts = tuple(part for part in str(relative).replace('\\', '/').split('/') if part and part != '.')
    if '..' in parts or any(':' in part for part in parts):
        raise ValueError('Resource path must be relative without parent traversal')
    if not parts:
        return RESOURCE_COMPAT
    first, *rest = parts
    if first.startswith('pc-'):
        return RESOURCE_ROOT.joinpath('pc', first[3:], *rest)
    if first == 'maps':
        return RESOURCE_ROOT.joinpath('mobile/map-models', *rest)
    if first.startswith('backup-') or re.fullmatch(r'\d+(?:\.\d+){3}', first):
        return RESOURCE_ROOT.joinpath('mobile', first, *rest)
    if first == 'tools':
        return RESOURCE_ROOT.joinpath('tools', *rest)
    if len(parts) == 1 and Path(first).suffix:
        return RESOURCE_COMPAT / first
    return RESOURCE_ROOT.joinpath('legacy-3d', *parts)

def resolve_recorded_path(value, app='3d'):
    """Resolve historical paths without modifying the original report or requiring old folders."""
    if app not in ('2d', '3d'):
        raise ValueError('Unknown app')
    normalized = re.sub('/+', '/', str(value).replace('\\', '/'))
    roots = [('D:/Programming/map-tool-3D', APP_3D), ('D:/Programming/map-tools', APP_2D)]
    base = APP_3D if app == '3d' else APP_2D
    relative = None
    for old, current in roots:
        if normalized.casefold() == old.casefold():
            return current
        if normalized.casefold().startswith(old.casefold() + '/'):
            relative = normalized[len(old) + 1:]
            base = current
            break
    if relative is None:
        if Path(value).is_absolute():
            return Path(value)
        relative = normalized
    if relative == 'android-static-analysis' or relative.startswith('android-static-analysis/'):
        relative = 'resources/' + relative[len('android-static-analysis/'):]
    if relative == 'source' or relative.startswith('source/'):
        return CURATED / relative[7:] if relative != 'source' else CURATED
    if relative == 'resources' or relative.startswith('resources/'):
        return resource_path(relative[10:] if relative != 'resources' else '')
    return base / relative
