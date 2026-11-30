"""Search verified PC plaintext payloads for exact gameplay configuration clues."""
import argparse
import collections
import gzip
import hashlib
import json
from pathlib import Path
import re
import struct
import time
import zlib

import extract_plain_game_resources as extraction
from find_pc_commander_resources import load, native_decoder

TERMS = ['Cracked_Breakthrough_Commander', 'BreakthroughVehicleSpawnerTable',
         'VehicleSpawnerCommonInfoOfTemplateTable', 'DeployVehicleRefreshCD',
         'PlayerDeployVehicleCD', 'SpawnerActiveConditionInfoMap',
         'MaxNumberForSingleUse', 'CommanderVehicleDeployLockTable',
         'BreakthroughRebornConfigTable', '指挥官烬区攻防']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--indexes', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    root, output = args.root.resolve(), args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    extraction.decompress_oodle = native_decoder(root)
    patterns = {term: [term.encode('utf-8'), term.encode('utf-16-le')] for term in TERMS}
    summary = collections.Counter()
    hits = []
    started = time.monotonic()
    for number, file in enumerate(sorted(args.indexes.glob('*.json.gz'))):
        with gzip.open(file, 'rt', encoding='utf-8') as handle:
            pak = json.load(handle)
        if 'optional' in pak['pak']:
            continue
        with (root / pak['pak']).open('rb') as handle:
            for record in pak['records']:
                if record['encrypted'] or record['deleted'] or not 0 < record['unpacked_bytes'] <= 2 * 1024 * 1024:
                    continue
                try:
                    data = load(handle, record, pak['compression_methods'])
                    summary['verified_payloads_searched'] += 1
                    search = data
                    nested = False
                    if data[:8] == b'\xc1\x83\x2a\x9e\0\0\0\0' and len(data) >= 48:
                        packed, unpacked, block_packed, block_unpacked = struct.unpack_from('<4Q', data, 16)
                        if packed == block_packed == len(data) - 48 and unpacked == block_unpacked and unpacked <= 16 * 1024 * 1024:
                            expanded = zlib.decompress(data[48:])
                            if len(expanded) != unpacked:
                                raise ValueError('Nested archive length mismatch')
                            search, nested = expanded, True
                            summary['nested_archives_searched'] += 1
                    found = [term for term, alternatives in patterns.items() if any(p in search for p in alternatives)]
                    if not found:
                        continue
                    filename = f'pak-{number:03}-record-{record["record"]:06}.bin'
                    (output / filename).write_bytes(data)
                    printable = [s.decode('ascii', errors='replace') for s in re.findall(rb'[\x20-\x7e]{6,}', search)
                                 if any(term.encode('ascii', errors='ignore') in s for term in found if term.isascii())]
                    hits.append({'pak': pak['pak'], 'record': record['record'], 'offset': record['offset'],
                                 'sha256': hashlib.sha256(data).hexdigest(), 'output': filename,
                                 'nested_zlib': nested, 'terms': found, 'ascii_context': printable[:30]})
                    summary['matching_payloads'] += 1
                except (ValueError, zlib.error) as error:
                    summary['errors'] += 1
        if number % 20 == 0:
            print(json.dumps({'pak': number, **summary, 'seconds': round(time.monotonic() - started, 1)}), flush=True)
    report = {'root': str(root), 'summary': dict(summary), 'terms': TERMS, 'hits': hits,
              'scope': 'all_nonoptional_plaintext_records_up_to_2MiB',
              'seconds': round(time.monotonic() - started, 1)}
    (output / 'text-search-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'summary': dict(summary), 'hits': hits[:8]}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
