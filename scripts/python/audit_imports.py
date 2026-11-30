"""Report installed third-party distributions imported by extraction scripts; never execute those scripts."""
import ast
import importlib.metadata
import importlib.util
import json
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[2]
files = sorted((root / 'apps/2d/scripts').glob('*.py')) + sorted((root / 'apps/3d/scripts').glob('*.py'))
local = {p.stem for p in files} | {'workspace_paths', 'deltaforce_paths'}
for directory in [root / 'apps/2d/scripts', root / 'apps/3d/scripts']:
    local.update(p.name for p in directory.iterdir() if p.is_dir())
names = set()
for file in files:
    for node in ast.walk(ast.parse(file.read_text(encoding='utf-8-sig'))):
        if isinstance(node, ast.Import):
            names.update(alias.name.split('.')[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            names.add(node.module.split('.')[0])
mapping = importlib.metadata.packages_distributions()
distributions = {}
unresolved = []
for name in sorted(names - sys.stdlib_module_names - local):
    try:
        if importlib.util.find_spec(name) and name in mapping:
            for distribution in mapping[name]:
                distributions[distribution] = importlib.metadata.version(distribution)
        else:
            unresolved.append(name)
    except (ImportError, ValueError):
        unresolved.append(name)
print(json.dumps({'required': distributions, 'unresolved_or_blender': unresolved}, indent=2))
