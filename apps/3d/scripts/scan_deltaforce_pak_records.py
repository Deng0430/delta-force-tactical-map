"""Read DeltaForce's on-disk reordered Pak entry headers without an index.

The layout is cross-checked against already readable patch indexes before use.
This does not decrypt or alter archives; encrypted payloads remain untouched.
"""
import collections
import json
from pathlib import Path
import struct


def read_record(handle, absolute, relative, limit):
    def read(fmt):
        count = struct.calcsize('<' + fmt)
        data = handle.read(count)
        if len(data) != count:
            raise ValueError('Short entry header')
        values = struct.unpack('<' + fmt, data)
        return values[0] if len(values) == 1 else values

    handle.seek(absolute)
    method = read('I')
    stored_offset = read('q')
    if method > 5 or stored_offset < 0:
        raise ValueError('Not a supported entry header')
    blocks = []
    if method:
        count = read('i')
        if not 0 < count <= 65535:
            raise ValueError('Invalid block count')
        for _ in range(count):
            first, last = read('qq')
            if first < 0 or last <= first or last > limit:
                raise ValueError('Invalid compression block bounds')
            blocks.append([first, last - first])
    flags = read('B')
    block_size = read('I')
    unpacked = read('q')
    digest = handle.read(20)
    packed = read('q')
    header_size = handle.tell() - absolute
    if flags > 3 or min(packed, unpacked) < 0 or packed > limit or unpacked > 2**33:
        raise ValueError('Invalid entry sizes/flags')
    if method == 0 and packed != unpacked:
        raise ValueError('Uncompressed entry size mismatch')
    if blocks and blocks[0][0] != header_size:
        raise ValueError('Unexpected relative block start')
    encrypted = bool(flags & 1)
    storage = packed
    if encrypted:
        storage = (packed + 15) // 16 * 16
        if blocks:
            storage = max(storage, max(a + (b + 15) // 16 * 16 for a, b in blocks) - header_size)
    if relative + header_size + storage > limit:
        raise ValueError('Entry extends past primary index')
    if not packed and not unpacked and not flags & 2:
        # Zero-byte regular files are legal, but still require a nonzero hash.
        if digest == b'\0' * 20:
            raise ValueError('No evidence for a zero-length file header')
    return {'offset': relative, 'header_size': header_size, 'packed_bytes': packed,
            'unpacked_bytes': unpacked, 'storage_bytes': storage, 'encrypted': encrypted,
            'deleted': bool(flags & 2), 'compression_index': method,
            'compression_block_size': block_size, 'blocks': blocks,
            'stored_offset': stored_offset, 'content_hash_sha1': digest.hex()}


def main():
    root = Path(__file__).resolve().parents[1] / 'resources' / 'backup-20261109111225'
    index = json.loads((root / 'plain-pak-assets.json').read_text(encoding='utf-8'))
    offsets = json.loads((root / 'resource-offsets.json').read_text(encoding='utf-8'))
    checked = 0
    mismatches = []
    targets = []
    with (root / 'com.tencent.tmgp.dfm.tar.bak').open('rb') as handle:
        for pak in index['paks']:
            for expected in pak['files']:
                try:
                    actual = read_record(handle, pak['backup_offset'] + expected['offset'], expected['offset'], pak['pak_size'])
                    match = all(actual[k] == expected[k] for k in ('header_size', 'packed_bytes', 'unpacked_bytes', 'encrypted', 'compression_index'))
                    if not match:
                        raise ValueError('Header does not match the readable index')
                    checked += 1
                except ValueError as error:
                    mismatches.append({'pak': pak['pak'], 'path': expected['path'], 'error': str(error)})
        if mismatches:
            print(json.dumps({'verified_headers': checked, 'mismatch_count': len(mismatches), 'first_mismatch': mismatches[:1]}, indent=2))
            raise ValueError('Reordered layout did not pass cross-validation')
        for entry in offsets['resources']:
            if not any(term in entry['name'] for term in ('pakchunk82-', 'pakchunk80-', 'pakchunk139-', 'pakchunk214-')):
                continue
            pos = 0
            records = []
            error = None
            limit = entry['pak']['index_offset']
            while pos < limit:
                try:
                    record = read_record(handle, entry['offset_data'] + pos, pos, limit)
                    records.append(record)
                    pos += record['header_size'] + record['storage_bytes']
                except ValueError as failure:
                    error = str(failure)
                    break
                if len(records) > 200000:
                    raise ValueError('Record bound exceeded')
            targets.append({'pak': entry['name'], 'backup_offset': entry['offset_data'], 'pak_size': entry['size_bytes'],
                            'body_limit': limit, 'scan_end': pos, 'complete_body_scan': pos == limit,
                            'error': error, 'record_count': len(records),
                            'encrypted_payload_count': sum(r['encrypted'] for r in records),
                            'compression_counts': dict(collections.Counter(r['compression_index'] for r in records)),
                            'records': records})
    report = {'verified_headers_against_readable_indexes': checked, 'mismatches': mismatches,
              'payloads_extracted': False, 'targets': targets}
    (root / 'sequential-resource-records.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'verified_headers': checked, 'targets': [{k: v for k, v in t.items() if k != 'records'} for t in targets]}, indent=2))


if __name__ == '__main__':
    main()
