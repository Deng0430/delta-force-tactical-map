"""Find offline PC commander evidence in plaintext Pak records only."""
import argparse
import collections
import ctypes
import gzip
import hashlib
import json
from pathlib import Path
import re
import struct
import time

import extract_plain_game_resources as extraction
from read_plain_unreal_packages import read_package, read_properties
from scan_deltaforce_pak_records import read_record

MAGIC = b'\xc1\x83\x2a\x9e'
INTEREST = re.compile(r'Cracked|BreakthroughVehicleSpawner|VehicleSpawnerCommonInfo|'
                      r'CommanderVehicleDeployLock|RedeployCommanderConfig|'
                      r'BreakthroughRebornConfig|RankSkillConfig', re.I)


def native_decoder(root):
    library = ctypes.CDLL(str(root / 'DeltaForce/Binaries/Win64/oo2core_8_win64.dll'))
    function = library.OodleLZ_Decompress
    function.restype = ctypes.c_ssize_t
    function.argtypes = [ctypes.c_void_p, ctypes.c_ssize_t, ctypes.c_void_p, ctypes.c_ssize_t,
                         ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_void_p,
                         ctypes.c_ssize_t, ctypes.c_void_p, ctypes.c_void_p,
                         ctypes.c_void_p, ctypes.c_ssize_t, ctypes.c_int]

    def decompress(data, expected, scratch=None):
        if not 0 < expected <= 16 * 1024 * 1024:
            raise ValueError('Oodle block exceeds bounded decoder budget')
        source = ctypes.create_string_buffer(data)
        destination = ctypes.create_string_buffer(expected)
        size = function(source, len(data), destination, expected, 1, 0, 0,
                        None, 0, None, None, None, 0, 3)
        if size != expected:
            raise ValueError(f'Oodle length mismatch: {size}/{expected}')
        return destination.raw

    return decompress


def records(path):
    size = path.stat().st_size
    with path.open('rb') as handle:
        handle.seek(max(0, size - 1024))
        tail = handle.read()
        magic = tail.rfind(struct.pack('<I', 0x5a6f12e1))
        version, limit, index_size = struct.unpack_from('<iqq', tail, magic + 4)
        if magic < 17 or version != 11 or not 0 <= limit <= limit + index_size <= size:
            raise ValueError('Unsupported Pak footer')
        methods = [tail[p:p + 32].split(b'\0', 1)[0].decode('ascii')
                   for p in range(magic + 44, len(tail) - 31, 32)]
        result = []
        position = 0

        def checked(at):
            item = read_record(handle, at, at, limit)
            if (not item['deleted'] and item['unpacked_bytes'] == 0
                    and item['content_hash_sha1'] != hashlib.sha1(b'').hexdigest()):
                raise ValueError('Possible zero padding')
            if item['compression_index'] and not methods[item['compression_index'] - 1]:
                raise ValueError('Unknown compression method')
            return item

        while position < limit:
            try:
                item = checked(position)
            except (ValueError, struct.error):
                aligned = (position + 2047) // 2048 * 2048
                if not position < aligned < limit:
                    raise
                handle.seek(position)
                padding = handle.read(aligned - position)
                if len(padding) != aligned - position or any(padding):
                    raise
                item = checked(aligned)
                position = aligned
            item['record'] = len(result)
            result.append(item)
            position += item['header_size'] + item['storage_bytes']
        if position != limit:
            raise ValueError('Incomplete record traversal')
    return result, methods


def load(handle, item, methods):
    method = 'None' if not item['compression_index'] else methods[item['compression_index'] - 1]
    return extraction.extract_record(handle, 0, item, method, None)[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--max-kib', type=int, default=256)
    parser.add_argument('--tail-records', type=int, default=128)
    parser.add_argument('--pak-number', type=int, action='append')
    parser.add_argument('--min-kib', type=int, default=0)
    args = parser.parse_args()
    root, output = args.root.resolve(), args.output.resolve()
    if output == root or root in output.parents:
        raise ValueError('Output must be outside the installation')
    output.mkdir(parents=True, exist_ok=True)
    extraction.decompress_oodle = native_decoder(root)
    prior_root = Path(__file__).resolve().parents[1] / 'resources/pc-1.101.37119.18'
    prior = json.loads((prior_root / 'inspection-report.json').read_text(encoding='utf-8'))
    verified = 0
    for pak in prior['paks']:
        if verified >= 24:
            break
        with (root / pak['pak']).open('rb') as handle:
            for sample in pak['samples'][:2]:
                item = read_record(handle, sample['offset'], sample['offset'], pak['index_offset'])
                if load(handle, item, pak['compression_methods']) != (prior_root / sample['output']).read_bytes():
                    raise ValueError('Native decoder disagrees with previously verified sample')
                verified += 1
    summary = collections.Counter(native_decoder_crosschecked_samples=verified)
    packages = []
    failures = []
    started = time.monotonic()
    paths = sorted((root / 'DeltaForce').rglob('*.pak'))
    for number, path in enumerate(paths):
        if args.pak_number and number not in args.pak_number:
            continue
        relative = str(path.relative_to(root))
        cache = output / 'record-indexes' / f'pak-{number:03}.json.gz'
        cache.parent.mkdir(exist_ok=True)
        if cache.exists():
            with gzip.open(cache, 'rt', encoding='utf-8') as handle:
                cached = json.load(handle)
            if cached['pak'] != relative or cached['bytes'] != path.stat().st_size:
                raise ValueError('Record cache belongs to a different Pak')
            items, methods = cached['records'], cached['compression_methods']
        else:
            items, methods = records(path)
            with gzip.open(cache, 'wt', encoding='utf-8') as handle:
                json.dump({'pak': relative, 'bytes': path.stat().st_size,
                           'compression_methods': methods, 'records': items}, handle)
        summary['paks_indexed'] += 1
        if 'optional' in path.name:
            continue
        with path.open('rb') as handle:
            for item in items:
                if item['encrypted'] or item['deleted']:
                    continue
                if item['unpacked_bytes'] <= args.min_kib * 1024:
                    continue
                if not 0 < item['unpacked_bytes'] <= max(args.max_kib * 1024, 4 * 1024 * 1024 if item['record'] >= len(items) - args.tail_records else 0):
                    continue
                try:
                    data = load(handle, item, methods)
                    summary['plaintext_payloads_checked'] += 1
                    summary['plaintext_bytes_checked'] += len(data)
                    if not data.startswith(MAGIC):
                        continue
                    package, fname, resolve = read_package(data)
                    summary['parsed_package_headers'] += 1
                    names = [n for n in package['names'] if n.startswith('/Game/')]
                    info = {'pak_number': number, 'pak': relative, 'record': item['record'],
                            'is_map': package['is_map'], 'references': names,
                            'classes': dict(collections.Counter(e['class'] for e in package['exports'])),
                            'matched': bool(INTEREST.search('\n'.join(package['names'])))}
                    if info['matched']:
                        folder = output / 'matches' / f'pak-{number:03}-record-{item["record"]:06}'
                        folder.mkdir(parents=True, exist_ok=True)
                        (folder / 'header.bin').write_bytes(data)
                        info['header_sha256'] = hashlib.sha256(data).hexdigest()
                        info['folder'] = str(folder.relative_to(output))
                        maximum = max((e['serial_offset'] + e['serial_size'] for e in package['exports']), default=len(data))
                        expected = maximum - len(data) + 4
                        adjacent = item['record'] + (-1 if package['is_map'] else 1)
                        paired = None
                        if 0 <= adjacent < len(items):
                            candidate = items[adjacent]
                            if not candidate['encrypted'] and not candidate['deleted'] and candidate['unpacked_bytes'] == expected and expected <= 64 * 1024 * 1024:
                                paired = load(handle, candidate, methods)
                                if not paired.endswith(MAGIC):
                                    paired = None
                        info['verified_export_pair'] = paired is not None
                        if paired is not None:
                            (folder / 'exports.bin').write_bytes(paired)
                            info['exports_sha256'] = hashlib.sha256(paired).hexdigest()
                            summary['verified_export_pairs'] += 1
                            for export in package['exports']:
                                at = export['serial_offset'] - len(data)
                                try:
                                    props, end = read_properties(paired, at, at + export['serial_size'], fname, resolve)
                                    export.update(properties=props, native_offset=end)
                                except (ValueError, IndexError, struct.error, UnicodeError) as error:
                                    export['property_error'] = str(error)
                        package.update(source=info)
                        (folder / 'package.json').write_text(json.dumps(package, ensure_ascii=False, indent=2), encoding='utf-8')
                        summary['matched_package_headers'] += 1
                    packages.append(info)
                except (ValueError, IndexError, struct.error, UnicodeError) as error:
                    summary['failures'] += 1
                    if len(failures) < 100:
                        failures.append({'pak': relative, 'record': item['record'], 'error': str(error)})
        print(json.dumps({'pak': number, 'name': path.name, 'headers': summary['parsed_package_headers'],
                          'matches': summary['matched_package_headers'], 'checked': summary['plaintext_payloads_checked'],
                          'seconds': round(time.monotonic() - started, 1)}), flush=True)
        report = {'summary': dict(summary), 'packages': packages, 'failures': failures,
                  'scope': 'plaintext_small_records_and_package_tails_only',
                  'max_kib': args.max_kib, 'tail_records': args.tail_records}
        report_name = 'discovery-report-supplement.json' if args.pak_number else 'discovery-report.json'
        (output / report_name).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(dict(summary), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
