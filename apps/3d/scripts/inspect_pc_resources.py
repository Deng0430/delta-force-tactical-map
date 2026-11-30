"""Inspect local PC Pak records and verify a bounded plaintext sample.

Reads the installation without modifying it. Encrypted indexes and payloads
are skipped. Outputs are isolated from the existing mobile map recovery.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import struct
import tempfile
import time

from extract_plain_game_resources import classify, extract_record
from read_plain_unreal_packages import read_package
from scan_deltaforce_pak_records import read_record


def inspect(path, root, sample_count):
    size = path.stat().st_size
    with path.open('rb') as handle:
        handle.seek(max(0, size - 1024))
        tail = handle.read()
        magic = tail.rfind(struct.pack('<I', 0x5a6f12e1))
        if magic < 17 or magic + 44 > len(tail):
            raise ValueError('Supported Pak footer missing')
        version, limit, index_size = struct.unpack_from('<iqq', tail, magic + 4)
        if version != 11 or not 0 <= limit <= limit + index_size <= size:
            raise ValueError('Unsupported Pak footer bounds/version')
        methods = [tail[p:p + 32].split(b'\0', 1)[0].decode('ascii')
                   for p in range(magic + 44, len(tail) - 31, 32)]
        result = {'pak': str(path.relative_to(root)), 'bytes': size,
                  'version': version, 'index_encrypted': bool(tail[magic - 1]),
                  'index_offset': limit, 'index_size': index_size,
                  'compression_methods': methods, 'record_count': 0,
                  'encrypted_records': 0, 'deleted_records': 0,
                  'plaintext_records': 0, 'plaintext_unpacked_bytes': 0,
                  'verified_zero_padding_bytes': 0}
        position = 0
        candidates = []
        counts = collections.Counter()

        def checked_record(at):
            record = read_record(handle, at, at, limit)
            if (not record['deleted'] and record['unpacked_bytes'] == 0
                    and record['content_hash_sha1'] != hashlib.sha1(b'').hexdigest()):
                raise ValueError('Empty file hash does not match; possible alignment gap')
            if (record['compression_index']
                    and (record['compression_index'] > len(methods)
                         or not methods[record['compression_index'] - 1])):
                raise ValueError('Unknown compression method')
            return record

        try:
            while position < limit:
                try:
                    record = checked_record(position)
                except (ValueError, struct.error):
                    # PC bulk payloads may begin on a 2048-byte boundary.
                    # Skip only a fully verified zero gap; never hunt for a
                    # plausible header through arbitrary bytes.
                    aligned = (position + 2047) // 2048 * 2048
                    if not position < aligned < limit:
                        raise
                    handle.seek(position)
                    padding = handle.read(aligned - position)
                    if len(padding) != aligned - position or any(padding):
                        raise
                    record = checked_record(aligned)
                    result['verified_zero_padding_bytes'] += aligned - position
                    position = aligned
                record['record'] = result['record_count']
                result['record_count'] += 1
                if result['record_count'] > 2000000:
                    raise ValueError('Record count budget exceeded')
                counts[record['compression_index']] += 1
                if record['deleted']:
                    result['deleted_records'] += 1
                elif record['encrypted']:
                    result['encrypted_records'] += 1
                else:
                    result['plaintext_records'] += 1
                    result['plaintext_unpacked_bytes'] += record['unpacked_bytes']
                    if (len(candidates) < sample_count
                            and 0 < record['unpacked_bytes'] <= 2 * 1024 * 1024):
                        candidates.append(record)
                position += record['header_size'] + record['storage_bytes']
        except (ValueError, struct.error) as error:
            result['scan_error'] = str(error)
        result.update(scan_end=position, complete_body_scan=position == limit,
                      compression_counts=dict(counts), sample_candidates=candidates)
    return result


def sample(pak, root, output, number, scratch):
    folder = output / 'samples' / f'pak-{number:03}'
    results = []
    with (root / pak['pak']).open('rb') as handle:
        for record in pak.pop('sample_candidates'):
            item = {'record': record['record'], 'offset': record['offset']}
            try:
                method = ('None' if not record['compression_index']
                          else pak['compression_methods'][record['compression_index'] - 1])
                data, hashes = extract_record(handle, 0, record, method, scratch)
                folder.mkdir(parents=True, exist_ok=True)
                filename = folder / f"record-{record['record']:06}.bin"
                if filename.exists() and filename.read_bytes() != data:
                    raise ValueError('Refusing to overwrite a changed sample')
                filename.write_bytes(data)
                item.update(output=str(filename.relative_to(output)), compression=method,
                            **classify(data), **hashes)
                if item['starts_with_unreal_package_tag']:
                    try:
                        package, _, _ = read_package(data)
                        item['package'] = {
                            'is_map': package['is_map'],
                            'ue4_version': package['ue4_version'],
                            'classes': dict(collections.Counter(e['class'] for e in package['exports'])),
                            'export_names': [e['name'] for e in package['exports']],
                            'referenced_packages': [n for n in package['names'] if n.startswith('/Game/')],
                        }
                    except (ValueError, IndexError, UnicodeError, struct.error) as error:
                        item['package_parse_error'] = str(error)
            except Exception as error:
                item['error'] = f'{type(error).__name__}: {error}'
            results.append(item)
    pak['samples'] = results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--samples-per-pak', type=int, default=6)
    args = parser.parse_args()
    root, output = args.root.resolve(), args.output.resolve()
    if output == root or root in output.parents:
        raise ValueError('Outputs must be outside the game installation')
    if not 0 <= args.samples_per_pak <= 16:
        raise ValueError('Use 0..16 samples per Pak')
    output.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    results = []
    files = sorted((root / 'DeltaForce').rglob('*.pak'))
    with tempfile.TemporaryDirectory(prefix='pc-probe-', dir=output) as temporary:
        for number, path in enumerate(files):
            count = 1 if 'optional' in path.name else args.samples_per_pak
            if not args.samples_per_pak:
                count = 0
            pak = inspect(path, root, count)
            sample(pak, root, output, number, Path(temporary))
            results.append(pak)
            if number % 20 == 0:
                print(json.dumps({'paks': len(results), 'total': len(files),
                                  'seconds': round(time.monotonic() - started, 1)}), flush=True)
    samples = [s for p in results for s in p['samples']]
    classes = collections.Counter()
    for item in samples:
        classes.update(item.get('package', {}).get('classes', {}))
    summary = {
        'root': str(root), 'pak_count': len(results),
        'pak_bytes': sum(p['bytes'] for p in results),
        'complete_body_scans': sum(p['complete_body_scan'] for p in results),
        'encrypted_indexes': sum(p['index_encrypted'] for p in results),
        **{k: sum(p[k] for p in results) for k in
           ('record_count', 'encrypted_records', 'deleted_records',
            'plaintext_records', 'plaintext_unpacked_bytes')},
        'sample_count': len(samples),
        'sample_success': sum('error' not in s for s in samples),
        'sample_failures': sum('error' in s for s in samples),
        'sample_bytes': sum(s.get('bytes', 0) for s in samples),
        'parsed_package_headers': sum('package' in s for s in samples),
        'map_package_headers': sum(s.get('package', {}).get('is_map', False) for s in samples),
        'sample_export_classes': dict(classes),
        'seconds': round(time.monotonic() - started, 1),
        'encrypted_resources_extracted': 0,
        'scope': 'full_record_header_scan_and_bounded_plaintext_sample_only',
    }
    report = {'summary': summary, 'paks': results}
    (output / 'inspection-report.json').write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
