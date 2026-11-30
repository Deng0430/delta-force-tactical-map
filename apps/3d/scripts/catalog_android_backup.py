"""List a user-created local game backup, retaining resource metadata only.

Uses Android's tar listing operation. No data is restored or written on the
phone. No account, database, shared-preference, or log payload is read.
"""
import argparse
import collections
import json
from pathlib import Path, PurePosixPath
import re
import shlex
import subprocess

RESOURCE_SUFFIXES = ('.pak', '.utoc', '.ucas', '.obb', '.uasset', '.umap', '.ubulk', '.uexp', '.usmap')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--adb', required=True)
    parser.add_argument('--serial', required=True)
    parser.add_argument('--backup', required=True)
    args = parser.parse_args()
    expected = '/sdcard/WeShare/backup/Data/20261109111225/App/com.tencent.tmgp.dfm.tar.bak'
    if args.backup != expected:
        raise ValueError('Only the user-identified backup is accepted by this diagnostic')
    command = 'tar -tvf ' + shlex.quote(args.backup)
    result = subprocess.run([args.adb, '-s', args.serial, 'exec-out', command],
                            capture_output=True, timeout=180)
    if len(result.stdout) > 64 * 1024 * 1024:
        raise ValueError('Listing exceeds metadata budget')
    rows = result.stdout.decode('utf-8', errors='replace').splitlines()
    pattern = re.compile(r'^(\S+)\s+\S+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s+(.*)$')
    total = 0
    file_count = 0
    parsed_count = 0
    resources = []
    extensions = collections.Counter()
    resource_dirs = collections.Counter()
    possible_manifests = []
    for row in rows:
        match = pattern.match(row)
        if not match:
            continue
        mode, size, name = match.group(1), int(match.group(2)), match.group(3)
        parsed_count += 1
        if not mode.startswith('-'):
            continue
        file_count += 1
        total += size
        path = PurePosixPath(name)
        suffix = path.suffix.lower()
        extensions[suffix] += 1
        normalized = name.lower()
        if normalized.endswith(RESOURCE_SUFFIXES):
            if not name.startswith('data/user/0/com.tencent.tmgp.dfm/') or '..' in path.parts:
                raise ValueError('Unexpected resource member path')
            resources.append({'name': name, 'size_bytes': size})
            resource_dirs[str(path.parent)] += size
        if '/files/' in normalized and not re.search(r'/(logs?|shared_prefs|databases|app_webview)/', normalized):
            if re.search(r'(paklist|reslist|resource.*manifest|pak.*manifest|chunk.*manifest|assetregistry|pakkey|cryptokey)', path.name, re.I):
                possible_manifests.append({'name': name, 'size_bytes': size})
    output = Path(__file__).resolve().parents[1] / 'resources' / 'backup-20261109111225'
    output.mkdir(parents=True, exist_ok=True)
    summary = {'source_backup': args.backup, 'listing_return_code': result.returncode,
               'listing_lines': len(rows), 'parsed_lines': parsed_count, 'regular_files': file_count,
               'listed_regular_file_bytes': total, 'resource_files': len(resources),
               'resource_bytes': sum(r['size_bytes'] for r in resources),
               'resource_directories': dict(resource_dirs), 'extension_counts': dict(extensions),
               'possible_resource_manifests': possible_manifests,
               'omitted_non_resource_names': True, 'payloads_extracted': False}
    if not parsed_count:
        # Permissions, numeric sizes and a redacted path prefix only for format diagnosis.
        summary['unparsed_line_prefixes'] = [row[:min(len(row), 48)] for row in rows[:3]]
    (output / 'resource-catalog.json').write_text(json.dumps({'summary': summary, 'resources': resources}, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)
    print(json.dumps({'largest_resource_entries': sorted(resources, key=lambda x:x['size_bytes'], reverse=True)[:15]}, ensure_ascii=False, indent=2), flush=True)


if __name__ == '__main__':
    main()
