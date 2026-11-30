"""Index only resource members of a local, user-created standard TAR backup.

Skips unrelated file payloads with seeks. Does not restore/extract the archive.
Supports a bounded partial snapshot while adb is still copying the container.
"""
import argparse
import collections
import json
from pathlib import Path, PurePosixPath
import tarfile

from inspect_android_apk import SubFile, inspect_header

EXPECTED_SIZE = 21256733184
GAME_ROOT = 'data/user/0/com.tencent.tmgp.dfm/files/UE4Game/DeltaForce/DeltaForce/'
RESOURCE_SUFFIXES = ('.pak', '.utoc', '.ucas', '.uasset', '.umap', '.ubulk', '.uexp', '.usmap')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--partial', action='store_true')
    args = parser.parse_args()
    folder = Path(__file__).resolve().parents[1] / 'resources' / 'backup-20261109111225'
    path = folder / 'com.tencent.tmgp.dfm.tar.bak'
    available_size = path.stat().st_size
    if not args.partial and available_size != EXPECTED_SIZE:
        raise ValueError('Backup copy is incomplete; final indexing refused')
    resources = []
    support = []
    file_count = 0
    stopped_at = None
    with path.open('rb') as handle, tarfile.open(fileobj=handle, mode='r:') as archive:
        while archive.offset + 512 <= available_size:
            member = archive.next()
            if member is None:
                break
            if not member.isfile():
                continue
            file_count += 1
            end = member.offset_data + member.size
            if end > available_size:
                stopped_at = end
                break
            name = member.name
            p = PurePosixPath(name)
            if not name.startswith(GAME_ROOT) or '..' in p.parts:
                continue
            suffix = p.suffix.lower()
            record = {'name': name, 'offset_data': member.offset_data, 'size_bytes': member.size}
            if suffix in RESOURCE_SUFFIXES:
                if suffix == '.pak':
                    metadata = inspect_header(SubFile(handle, member.offset_data, member.size))
                    metadata.pop('signature_hex', None)
                    record['pak'] = metadata
                resources.append(record)
            elif '/Saved/Puffer/' in name or '/Saved/Dolphin/' in name or p.parent.as_posix() == GAME_ROOT.rstrip('/') + '/Saved':
                if suffix not in ('.log', '.png', '.jpg', '.jpeg') and '/Logs/' not in name:
                    support.append(record)
    counts = collections.Counter()
    for row in resources:
        info = row.get('pak', {})
        if 'pak_version' not in info:
            counts['unrecognized_container'] += 1
        elif info.get('index_encrypted') is True:
            counts['encrypted_index'] += 1
        elif info.get('index_encrypted') is False:
            counts['unencrypted_index'] += 1
        else:
            counts['encryption_flag_unresolved'] += 1
    result = {'source': str(path), 'expected_size': EXPECTED_SIZE, 'available_size': available_size,
              'partial_snapshot': args.partial, 'next_incomplete_member_end': stopped_at,
              'regular_members_seen': file_count, 'resource_count': len(resources),
              'resource_bytes': sum(r['size_bytes'] for r in resources), 'pak_counts': dict(counts),
              'resources': resources, 'resource_support_files': support,
              'unrelated_payloads_read': False, 'payloads_extracted': False}
    report = folder / ('resource-offsets.partial.json' if args.partial else 'resource-offsets.json')
    report.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in result.items() if k not in ('resources', 'resource_support_files')}, indent=2))
    print(json.dumps({'resource_support_file_count': len(support)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
