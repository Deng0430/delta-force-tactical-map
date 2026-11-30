"""Validate and decompress ONLY unencrypted UE resource records from a local backup.

No key search, game execution, private account data extraction or device writes.
The ooz executable is the public powzix/ooz v7.0 release, used offline.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import time
import zlib

from scan_deltaforce_pak_records import read_record


BASE = Path(__file__).resolve().parents[1]
ROOT = BASE / 'resources' / 'backup-20261109111225'
BACKUP = ROOT / 'com.tencent.tmgp.dfm.tar.bak'
OOZ = BASE / 'resources' / 'tools' / 'ooz' / '64bit' / 'ooz.exe'
MAGIC = b'\xc1\x83\x2a\x9e'


def decompress_oodle(data, expected_size, scratch):
    if not 0 <= expected_size <= 16 * 1024 * 1024:
        raise ValueError('Oodle block outside the bounded size budget')
    source = scratch / 'block.ooz'
    destination = scratch / 'block.dec'
    source.write_bytes(struct.pack('<Q', expected_size) + data)
    # ooz v7.0 leaves Windows stdout in text mode; use its binary file writer.
    result = subprocess.run([str(OOZ), '-d', '-f', str(source), str(destination)],
                            capture_output=True, timeout=20,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    output = destination.read_bytes() if result.returncode == 0 and destination.exists() else b''
    if result.returncode or len(output) != expected_size:
        raise ValueError(f'Oodle decode failed: code={result.returncode}, '
                         f'size={len(output)}/{expected_size}, '
                         f'message={result.stderr.decode(errors="replace")[:200]}')
    return output


def extract_record(handle, pak_base, record, method, scratch):
    if record['encrypted'] or record.get('deleted'):
        raise ValueError('Encrypted/deleted records are intentionally not extracted')
    if record['unpacked_bytes'] > 128 * 1024 * 1024:
        raise ValueError('Single resource exceeds bounded extraction budget')
    start = pak_base + record['offset']
    handle.seek(start + record['header_size'])
    compressed = handle.read(record['packed_bytes'])
    if len(compressed) != record['packed_bytes']:
        raise ValueError('Truncated compressed payload')
    compressed_hash_matches = hashlib.sha1(compressed).hexdigest() == record['content_hash_sha1']
    if method == 'None':
        output = compressed
    else:
        pieces = []
        remaining = record['unpacked_bytes']
        for offset, count in record['blocks']:
            handle.seek(start + offset)
            block = handle.read(count)
            if len(block) != count:
                raise ValueError('Truncated compression block')
            expected_size = min(record['compression_block_size'], remaining)
            if method == 'Oodle':
                part = decompress_oodle(block, expected_size, scratch)
            elif method == 'Zlib':
                part = zlib.decompress(block)
            else:
                raise ValueError(f'Unsupported compression method: {method}')
            if len(part) != expected_size:
                raise ValueError('Unexpected decompressed block size')
            pieces.append(part)
            remaining -= len(part)
        output = b''.join(pieces)
    if len(output) != record['unpacked_bytes']:
        raise ValueError('Unexpected decompressed record size')
    uncompressed_hash_matches = hashlib.sha1(output).hexdigest() == record['content_hash_sha1']
    if not compressed_hash_matches and not uncompressed_hash_matches:
        raise ValueError('Neither compressed nor uncompressed SHA1 matches entry hash')
    return output, {'packed_sha1_matches': compressed_hash_matches,
                    'unpacked_sha1_matches': uncompressed_hash_matches}


def classify(data):
    info = {'starts_with_unreal_package_tag': data.startswith(MAGIC),
            'ends_with_unreal_package_tag': data.endswith(MAGIC),
            'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
    if data.startswith(MAGIC) and len(data) >= 8:
        version = struct.unpack_from('<i', data, 4)[0]
        info['legacy_version_stored'] = version
        info['legacy_version_decoded'] = version // 659 if version % 659 == 0 else None
    return info


def sample_known(count, meshes=False):
    index = json.loads((ROOT / 'plain-pak-assets.json').read_text(encoding='utf-8'))
    all_files = [(p, f) for p in index['paks'] for f in p['files'] if not f['encrypted']]
    chosen = []
    if meshes:
        headers = [(p, f) for p, f in all_files if re.search(r'/SM_[^/]+\.uasset$', f['path'])]
        for p, header in headers[:count]:
            stem = header['path'].rsplit('.', 1)[0]
            chosen.extend((q, f) for q, f in all_files if q is p and f['path'].rsplit('.', 1)[0] == stem)
        count = len(chosen)
    for method in ('None', 'Zlib', 'Oodle'):
        if meshes:
            break
        matching = [(p, f) for p, f in all_files if f['compression_name'] == method]
        for suffix in ('.uasset', '.uexp', '.umap', '.ini'):
            choice = next(((p, f) for p, f in matching if f['path'].endswith(suffix)), None)
            if choice and choice not in chosen:
                chosen.append(choice)
    chosen += [(p, f) for p, f in all_files if (p, f) not in chosen][:max(0, count - len(chosen))]
    out = ROOT / ('known-mesh-samples' if meshes else 'known-resource-samples')
    out.mkdir(exist_ok=True)
    results = []
    with BACKUP.open('rb') as handle, tempfile.TemporaryDirectory(prefix='ooz-', dir=out) as scratch:
        for number, (pak, expected) in enumerate(chosen[:count]):
            record = read_record(handle, pak['backup_offset'] + expected['offset'], expected['offset'], pak['pak_size'])
            result = {'path': expected['path'], 'compression': expected['compression_name']}
            try:
                data, hashes = extract_record(handle, pak['backup_offset'], record, expected['compression_name'], Path(scratch))
                filename = f'sample-{number:03}.bin'
                (out / filename).write_bytes(data)
                result.update({'output': filename, **classify(data), **hashes})
            except (ValueError, subprocess.TimeoutExpired, zlib.error) as error:
                result['error'] = str(error)
            results.append(result)
    (out / 'report.json').write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(results, ensure_ascii=False, indent=2))
    return all('error' not in item for item in results)


def target_resources(chunk, limit):
    index = json.loads((ROOT / 'sequential-resource-records.json').read_text(encoding='utf-8'))
    targets = [p for p in index['targets'] if f'pakchunk{chunk}-' in p['pak']]
    if len(targets) != 1:
        raise ValueError('Exactly one validated target Pak is required')
    pak = targets[0]
    if not pak['complete_body_scan'] or index['mismatches']:
        raise ValueError('Sequential scan was not validated')
    out = ROOT / f'plain-chunk{chunk}'
    out.mkdir(exist_ok=True)
    results = []
    start = time.monotonic()
    with BACKUP.open('rb') as handle, tempfile.TemporaryDirectory(prefix='ooz-', dir=out) as scratch:
        handle.seek(pak['backup_offset'] + pak['pak_size'] - 1024)
        tail = handle.read(1024)
        magic = tail.rfind(struct.pack('<I', 0x5a6f12e1))
        methods = [tail[pos:pos + 32].split(b'\0', 1)[0].decode('ascii')
                   for pos in range(magic + 44, len(tail) - 31, 32)]
        for number, record in enumerate(pak['records']):
            if record['encrypted'] or record.get('deleted'):
                continue
            if limit and len(results) >= limit:
                break
            method = 'None' if not record['compression_index'] else methods[record['compression_index'] - 1]
            result = {'record': number, 'offset': record['offset'], 'compression': method}
            try:
                data, hashes = extract_record(handle, pak['backup_offset'], record, method, Path(scratch))
                filename = f'record-{number:05}-{record["offset"]:09}.bin'
                (out / filename).write_bytes(data)
                result.update({'output': filename, **classify(data), **hashes})
            except (ValueError, subprocess.TimeoutExpired, zlib.error) as error:
                result['error'] = str(error)
            results.append(result)
            if len(results) % 100 == 0:
                print(json.dumps({'processed': len(results), 'failures': sum('error' in r for r in results),
                                  'seconds': round(time.monotonic() - start, 1)}), flush=True)
    summary = {'pak': pak['pak'], 'processed': len(results), 'success': sum('error' not in r for r in results),
               'failures': sum('error' in r for r in results),
               'package_headers': sum(r.get('starts_with_unreal_package_tag', False) for r in results),
               'export_stream_candidates': sum(r.get('ends_with_unreal_package_tag', False) for r in results),
               'bytes_extracted': sum(r.get('bytes', 0) for r in results),
               'compression': dict(collections.Counter(r['compression'] for r in results)),
               'seconds': round(time.monotonic() - start, 1), 'encrypted_records_extracted': 0}
    (out / 'report.json').write_text(json.dumps({'summary': summary, 'records': results}, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if summary['failures']:
        print(json.dumps([r for r in results if 'error' in r][:3], ensure_ascii=False, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sample-known', type=int)
    parser.add_argument('--sample-mesh', type=int)
    parser.add_argument('--chunk', type=int, choices=(82, 80, 139), default=82)
    parser.add_argument('--limit', type=int, default=0)
    args = parser.parse_args()
    if args.sample_known or args.sample_mesh:
        if not sample_known(args.sample_mesh or args.sample_known, meshes=bool(args.sample_mesh)):
            raise SystemExit(1)
    else:
        target_resources(args.chunk, args.limit)


if __name__ == '__main__':
    main()
