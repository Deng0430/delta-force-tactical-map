"""Restore pruned, published candidate exports only when explicitly needed.

Never alias writable candidate outputs to the delivered model. The small receipt
is created only after proving that candidate and published files are identical.
"""
import hashlib
import json
from pathlib import Path
import re
import shutil
import stat
import tempfile

RECEIPT = 'published-exports-cache.json'


def linked(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    # Also works in Blender's Python where Path.is_junction may be unavailable.
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0)
                                           & getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0))


def digest(path):
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def safe_file(root, relative):
    if (not isinstance(relative, str) or not relative or '\\' in relative
            or ':' in relative or relative.startswith('/')
            or any(p in ('', '.', '..') for p in relative.split('/'))):
        raise ValueError('Invalid export cache relative path')
    target = root.joinpath(*relative.split('/'))
    current = root
    for part in relative.split('/'):
        current /= part
        if linked(current):
            raise ValueError('Export cache must not traverse links')
    if not target.resolve().is_relative_to(root.resolve()):
        raise ValueError('Export cache path escaped its root')
    return target


def restore_published_exports(candidate_root, published_dir):
    """Lazily create independent copies; return False for a normal candidate.

    If source catalogues or the published files changed after pruning, fail
    closed. An explicit build --rebuild can generate a fresh candidate instead.
    Copies are checked before exposing the restored directory to any writer.
    """
    candidate_root, published_dir = Path(candidate_root), Path(published_dir)
    exports = candidate_root / 'exports'
    if linked(exports):
        raise ValueError('Writable candidate exports must not be linked')
    if exports.exists():
        if not exports.is_dir():
            raise ValueError('Candidate exports is not a directory')
        if any(exports.iterdir()):
            return False
    receipt = candidate_root / RECEIPT
    if not receipt.exists():
        return False
    if exports.resolve() == published_dir.resolve():
        raise ValueError('Candidate and delivered exports must be independent')
    data = json.loads(receipt.read_text(encoding='utf-8-sig'))
    if data.get('version') != 1 or not data.get('files') or not data.get('inputs'):
        raise ValueError('Invalid published export cache receipt')
    for item in data['inputs']:
        source = safe_file(candidate_root, item['path'])
        if not source.is_file() or digest(source) != item['sha256']:
            raise ValueError('Candidate source changed since pruning; run build --rebuild')
    names = set()
    for item in data['files']:
        name = item['name']
        safe_file(published_dir, name)
        if ('/' in name or name in names or not isinstance(item['bytes'], int)
                or item['bytes'] < 0 or not re.fullmatch('[0-9a-f]{64}', item['sha256'])):
            raise ValueError('Invalid or duplicate export cache file record')
        names.add(name)
    # TemporaryDirectory removes only this newly created staging directory.
    with tempfile.TemporaryDirectory(prefix='.exports-restore-', dir=candidate_root) as temporary:
        staged = Path(temporary) / 'exports'
        staged.mkdir()
        for item in data['files']:
            source = safe_file(published_dir, item['name'])
            if not source.is_file() or source.stat().st_size != item['bytes']:
                raise ValueError('Delivered model changed since pruning; run build --rebuild')
            copied = staged / item['name']
            shutil.copy2(source, copied)
            if copied.stat().st_size != item['bytes'] or digest(copied) != item['sha256']:
                raise ValueError('Delivered model hash differs from the pruned candidate')
        if exports.exists():
            exports.rmdir()  # Empty directory only; never remove an existing candidate.
        staged.rename(exports)
    return True
