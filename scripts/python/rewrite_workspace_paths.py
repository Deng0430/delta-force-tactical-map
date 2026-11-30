"""Generate a reviewed-shape patch for legacy absolute path literals, without executing extraction code."""
import ast
import difflib
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys

sys.stdout.reconfigure(encoding='utf-8')

root = Path(__file__).resolve().parents[2]
journal = root.parent / 'delta-force-resources/manifests/new-entry-rebuild-2026-11-16'
changes = []
prefixes = [('D:/Programming/map-tool-3D', 'APP_3D'), ('D:/Programming/map-tools', 'APP_2D')]
for directory in [root / 'apps/2d/scripts', root / 'apps/3d/scripts']:
    for file in sorted(directory.glob('*.py')):
        if file.name in {'workspace_paths.py', 'project_paths.py'}:
            continue
        original = file.read_text(encoding='utf-8-sig')
        tree = ast.parse(original)
        parents = {child: parent for parent in ast.walk(tree) for child in ast.iter_child_nodes(parent)}
        lines = original.encode('utf-8').splitlines(keepends=True)
        offsets = [0]
        for line in lines:
            offsets.append(offsets[-1] + len(line))
        edits = []
        for node in ast.walk(tree):
            if not isinstance(node, ast.Constant) or not isinstance(node.value, str):
                continue
            parent = parents.get(node)
            if isinstance(parent, ast.JoinedStr):
                continue
            normalized = re.sub('/+', '/', node.value.replace('\\', '/'))
            for prefix, name in prefixes:
                if normalized.casefold() != prefix.casefold() and not normalized.casefold().startswith(prefix.casefold() + '/'):
                    continue
                relative = normalized[len(prefix):].lstrip('/')
                if relative == 'source' or relative.startswith('source/'):
                    suffix = relative[7:]
                    replacement = 'str(CURATED' + (' / ' + repr(suffix) if suffix else '') + ')'
                elif relative == 'resources' or relative.startswith('resources/'):
                    replacement = 'str(resource_path(' + repr(relative[10:]) + '))'
                else:
                    replacement = 'str(' + name + (' / ' + repr(relative) if relative else '') + ')'
                edits.append((offsets[node.lineno - 1] + node.col_offset, offsets[node.end_lineno - 1] + node.end_col_offset, replacement.encode('utf-8')))
                break
        if not edits:
            continue
        revised = original.encode('utf-8')
        for start, end, replacement in sorted(edits, reverse=True):
            revised = revised[:start] + replacement + revised[end:]
        revised = revised.decode('utf-8')
        updated_tree = ast.parse(revised)
        insert = 0
        for node in updated_tree.body:
            if (isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)) or (isinstance(node, ast.ImportFrom) and node.module == '__future__'):
                insert = node.end_lineno
            else:
                break
        bootstrap = (
            'from pathlib import Path as _WorkspacePath\n'
            'import sys as _workspace_sys\n'
            '_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))\n'
            'from workspace_paths import APP_2D, APP_3D, CURATED, resource_path\n'
        )
        chunks = revised.splitlines(keepends=True)
        chunks.insert(insert, bootstrap)
        revised = ''.join(chunks)
        ast.parse(revised)
        relative = file.relative_to(root).as_posix()
        backup = journal / 'scripts-before' / relative
        backup.parent.mkdir(parents=True, exist_ok=True)
        if backup.exists():
            if backup.read_bytes() != file.read_bytes():
                raise RuntimeError('Backup already differs: ' + relative)
        else:
            shutil.copy2(file, backup)
        changes.append({'path': relative, 'before': original, 'after': revised, 'literals': len(edits)})
patch = ['*** Begin Patch']
for change in changes:
    patch.append('*** Update File: ' + str(root / change['path']))
    diff = list(difflib.unified_diff(change['before'].splitlines(), change['after'].splitlines(), n=3))
    patch.extend('@@' if line.startswith('@@') else line for line in diff[2:])
patch.append('*** End Patch')
journal.mkdir(parents=True, exist_ok=True)
(journal / 'path-rewrite.json').write_text(json.dumps([
    {'path': c['path'], 'literals': c['literals'], 'beforeSha256': hashlib.sha256(c['before'].encode()).hexdigest(), 'afterSha256': hashlib.sha256(c['after'].encode()).hexdigest()}
    for c in changes], indent=2), encoding='utf-8')
print('\n'.join(patch))
