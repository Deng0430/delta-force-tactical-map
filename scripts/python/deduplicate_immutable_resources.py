"""Deduplicate immutable extracted originals, retaining every referenced path.

Mutable JSON/configuration, generated geometry, textures and model outputs are
deliberately excluded. Shared originals become read-only to prevent linked
copies from being silently edited together. No directories are removed.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
import uuid

sys.dont_write_bytecode = True
RAW_EXTENSIONS = {'.uasset', '.uexp', '.umap', '.ubulk', '.uptnl'}


def is_original(relative):
    suffix = Path(relative).suffix.lower()
    return suffix in RAW_EXTENSIONS or (suffix == '.bin' and bool(re.search(
        r'/(?:raw|plain-main|plain-optional|plain-chunk[0-9]+)/|/commander-discovery/matches/',
        relative)))


def checked_path(root, relative):
    if (not relative or '\\' in relative or ':' in relative or relative.startswith('/')
            or any(part in ('', '.', '..') for part in relative.split('/'))):
        raise ValueError('Unsafe relative path: ' + relative)
    root = Path(root)
    current = root
    for part in (None, *relative.split('/')):
        if part is not None:
            current /= part
        info = current.lstat()
        if stat.S_ISLNK(info.st_mode) or (getattr(info, 'st_file_attributes', 0)
                                        & getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0)):
            raise ValueError('Refusing linked resource path: ' + str(current))
    if not current.resolve().is_relative_to(root.resolve()) or not current.is_file():
        raise ValueError('Not a physical resource file inside the named root')
    return current


def sha256(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def identity(file):
    info = file.stat()
    return info.st_dev, info.st_ino


def readonly(file):
    info = file.stat()
    if os.name == 'nt':
        return bool(info.st_file_attributes & stat.FILE_ATTRIBUTE_READONLY)
    return not bool(info.st_mode & stat.S_IWUSR)


def freeze(file):
    os.chmod(file, file.stat().st_mode & ~(stat.S_IWUSR | stat.S_IWGRP | stat.S_IWOTH))


def snapshot(root, relative, expected_bytes, expected_hash):
    file = checked_path(root, relative)
    before = file.stat()
    if before.st_size != expected_bytes or before.st_nlink != 1 or readonly(file):
        return None
    if sha256(file) != expected_hash:
        raise ValueError('Original no longer matches the audited hash: ' + relative)
    after = file.stat()
    if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (
            after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns):
        raise ValueError('File changed during verification: ' + relative)
    return {'path': relative, 'id': [after.st_dev, after.st_ino],
            'mtime_ns': after.st_mtime_ns, 'mode': after.st_mode}


def prepare(root, audit, progress=False):
    groups = []
    eligible = [g for g in audit['duplicateGroups']
                if sum(is_original(p) for p in g['paths']) > 1]
    for number, group in enumerate(eligible, 1):
        records = []
        for relative in sorted(group['paths'], key=lambda p: (not p.startswith('pc/'), len(p), p)):
            if not is_original(relative):
                continue
            try:
                record = snapshot(root, relative, group['bytesEach'], group['sha256'])
            except FileNotFoundError:
                continue
            if record:
                records.append(record)
        if len(records) > 1:
            groups.append({'sha256': group['sha256'], 'bytesEach': group['bytesEach'],
                           'source': records[0], 'duplicates': records[1:]})
        if progress and number % 1000 == 0:
            print(f'Fresh SHA-256 verified {number}/{len(eligible)} original-resource groups', flush=True)
    return groups


def check_snapshot(root, record, size, digest, allow_links=False):
    file = checked_path(root, record['path'])
    info = file.stat()
    if ([info.st_dev, info.st_ino] != record['id'] or info.st_size != size
            or info.st_mtime_ns != record['mtime_ns']
            or (not allow_links and info.st_nlink != 1) or sha256(file) != digest):
        raise ValueError('Refusing a changed deduplication target: ' + record['path'])
    return file


def apply_group(root, group, log):
    source = check_snapshot(root, group['source'], group['bytesEach'], group['sha256'])
    replaced = 0
    try:
        for record in group['duplicates']:
            target = check_snapshot(root, record, group['bytesEach'], group['sha256'])
            if readonly(target):
                raise ValueError('Target became read-only after planning')
            if identity(source)[0] != identity(target)[0]:
                raise ValueError('Hardlinks must stay on one volume')
            temporary = target.with_name('.' + target.name + '.dedup-' + uuid.uuid4().hex)
            try:
                # New link first, atomic replacement second: the path is never
                # missing and retains identical bytes throughout the operation.
                os.link(source, temporary)
                os.replace(temporary, target)
                replaced += 1
            finally:
                if temporary.exists():
                    temporary.unlink()
            if identity(source) != identity(target):
                raise AssertionError('Replacement did not retain the verified source')
            log({'target': record['path'], 'source': group['source']['path'],
                 'sha256': group['sha256'], 'bytes': group['bytesEach'],
                 'originalMtimeNs': record['mtime_ns'], 'originalMode': record['mode']})
    finally:
        if replaced:
            # This shared read-only attribute blocks accidental in-place writes
            # at every alias. Derived/writable files are never linked here.
            freeze(source)
    if replaced:
        if sha256(source) != group['sha256'] or not readonly(source):
            raise AssertionError('Shared source integrity/read-only verification failed')
        for record in group['duplicates']:
            alias = checked_path(root, record['path'])
            if identity(alias) != identity(source) or not readonly(alias):
                raise AssertionError('Referenced original path was not preserved')
    return replaced


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--audit', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    audit = json.loads(args.audit.read_text(encoding='utf-8-sig'))
    root = Path(audit['root'])
    if root.resolve() != Path('D:/Programming/delta-force-resources').resolve():
        raise ValueError('Audit root is not the explicitly approved resource library')
    groups = prepare(root, audit, progress=True)
    count = sum(len(g['duplicates']) for g in groups)
    byte_count = sum(g['bytesEach'] * len(g['duplicates']) for g in groups)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    plan_path = args.output.with_suffix('.plan.json')
    plan_path.write_text(json.dumps({'root': str(root), 'groups': groups}, indent=2), encoding='utf-8')
    summary = {'root': str(root), 'status': 'verified-dry-run', 'groups': len(groups),
               'extraFiles': count, 'redundantDataBytes': byte_count,
               'policy': 'immutable original binaries only; preserve all paths; shared originals read-only',
               'mutableFilesUntouched': True, 'directoriesDeleted': 0, 'startedAt': time.time()}
    args.output.write_text(json.dumps(summary, indent=2), encoding='utf-8')
    print(json.dumps(summary), flush=True)
    if not args.apply:
        return
    journal_path = args.output.with_suffix('.operations.jsonl')
    if journal_path.exists():
        raise ValueError('Choose a fresh journal; do not replace a prior mutation log')
    applied_files = 0
    applied_bytes = 0
    try:
        with journal_path.open('x', encoding='utf-8') as journal:
            def log(item):
                journal.write(json.dumps(item, ensure_ascii=False) + '\n')
                journal.flush()
            for number, group in enumerate(groups, 1):
                replaced = apply_group(root, group, log)
                applied_files += replaced
                applied_bytes += replaced * group['bytesEach']
                if number % 500 == 0:
                    print(f'Deduplicated {number}/{len(groups)} groups; {applied_files} extra physical copies', flush=True)
            os.fsync(journal.fileno())
        summary.update(status='completed', appliedFiles=applied_files,
                       savedDataBytes=applied_bytes, completedAt=time.time(), journal=str(journal_path))
    except Exception as error:
        summary.update(status='stopped-on-error', error=str(error),
                       completedGroupsExtraFiles=applied_files, journal=str(journal_path))
        raise
    finally:
        args.output.write_text(json.dumps(summary, indent=2), encoding='utf-8')
    print(json.dumps(summary), flush=True)


if __name__ == '__main__':
    main()
