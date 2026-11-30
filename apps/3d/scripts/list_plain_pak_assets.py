"""Read directory and entry metadata from the backup's unencrypted Pak indexes.

No keys are used, and no asset payloads are extracted by this script.
The primary-index order follows CUE4Parse's documented DeltaForce adaptation.
"""
import collections
import hashlib
import json
from pathlib import Path
import re
import struct


class Cursor:
    def __init__(self, data, offset=0):
        self.data, self.pos = data, offset

    def read(self, count):
        if count < 0 or self.pos + count > len(self.data):
            raise ValueError('Index read outside bounds')
        result = self.data[self.pos:self.pos + count]
        self.pos += count
        return result

    def number(self, fmt):
        return struct.unpack('<' + fmt, self.read(struct.calcsize('<' + fmt)))[0]

    def string(self):
        count = self.number('i')
        if count == 0:
            return ''
        if abs(count) > 8192:
            raise ValueError('Unbounded string length')
        data = self.read(count if count > 0 else -count * 2)
        text = data.decode('utf-8' if count > 0 else 'utf-16-le')
        if not text.endswith('\0'):
            raise ValueError('Missing string terminator')
        return text[:-1]


def compact_entry(encoded, position, pak_size):
    c = Cursor(encoded, position)
    bits = c.number('I')
    block_size = c.number('I') if bits & 63 == 63 else (bits & 63) << 11
    compression = (bits >> 23) & 63
    offset = c.number('I' if bits & (1 << 31) else 'q')
    unpacked = c.number('I' if bits & (1 << 30) else 'q')
    encrypted = bool(bits & (1 << 22))
    packed = c.number('I' if bits & (1 << 29) else 'q') if compression else unpacked
    block_count = (bits >> 6) & 65535
    header_size = 53 + (4 + 16 * block_count if compression else 0)
    if min(offset, packed, unpacked) < 0 or offset + header_size + packed > pak_size:
        raise ValueError('Asset outside Pak bounds')
    if compression > 5 or block_count > 8192:
        raise ValueError('Unexpected compression fields')
    if block_count == 1:
        block_size = unpacked
    elif block_count == 0:
        block_size = 0
    blocks = []
    next_offset = offset + header_size
    if block_count == 1 and not encrypted:
        blocks.append([next_offset, packed])
    elif block_count:
        for _ in range(block_count):
            size = c.number('I')
            if size <= 0 or next_offset + size > pak_size:
                raise ValueError('Invalid compression block')
            blocks.append([next_offset, size])
            next_offset += ((size + 15) // 16 * 16) if encrypted else size
    return {'offset': offset, 'header_size': header_size, 'packed_bytes': packed,
            'unpacked_bytes': unpacked, 'encrypted': encrypted, 'compression_index': compression,
            'compression_block_size': block_size, 'blocks': blocks}


def normal_entry(c, pak_size):
    start = c.pos
    offset, packed, unpacked = c.number('q'), c.number('q'), c.number('q')
    compression = c.number('I')
    c.read(20)
    blocks = []
    if compression:
        count = c.number('i')
        if not 0 <= count <= 8192:
            raise ValueError('Invalid normal entry block count')
        for _ in range(count):
            a, b = c.number('q'), c.number('q')
            blocks.append([offset + a, b - a])
    flags = c.number('B')
    block_size = c.number('I')
    if min(offset, packed, unpacked) < 0 or offset + packed > pak_size:
        raise ValueError('Invalid normal entry bounds')
    return {'offset': offset, 'header_size': c.pos - start, 'packed_bytes': packed,
            'unpacked_bytes': unpacked, 'encrypted': bool(flags & 1), 'deleted': bool(flags & 2),
            'compression_index': compression, 'compression_block_size': block_size, 'blocks': blocks}


def parse_pack(handle, entry):
    info, base, pak_size = entry['pak'], entry['offset_data'], entry['size_bytes']
    if info.get('index_encrypted') is not False:
        raise ValueError('This reader only accepts unencrypted indexes')
    if info['pak_version'] != 11:
        raise ValueError('Unsupported observed Pak version')
    handle.seek(base + pak_size - 1024)
    tail = handle.read(1024)
    magic = tail.rfind(struct.pack('<I', 0x5a6f12e1))
    index_hash = tail[magic + 24:magic + 44]
    names = [chunk.split(b'\0', 1)[0].decode('ascii', errors='replace')
             for pos in range(magic + 44, len(tail), 32) if len(chunk := tail[pos:pos + 32]) == 32]
    handle.seek(base + info['index_offset'])
    data = handle.read(info['index_size'])
    c = Cursor(data)
    c.read(8)
    expected_files = c.number('i')
    mount = c.string()
    if not 0 <= expected_files < 2000000 or not mount.startswith('../../../'):
        raise ValueError('Invalid primary index')
    if c.number('i') != 1:
        raise ValueError('Missing path index')
    c.read(36)
    if c.number('i') != 1:
        raise ValueError('Missing directory index')
    directory_offset, directory_size, directory_hash = c.number('q'), c.number('q'), c.read(20)
    if not 0 <= directory_offset < pak_size or not 0 < directory_size < 32 * 1024 * 1024 or directory_offset + directory_size > pak_size:
        raise ValueError('Invalid directory bounds')
    encoded = c.read(c.number('i'))
    normal_count = c.number('i')
    if not 0 <= normal_count <= expected_files:
        raise ValueError('Invalid noncompact entry count')
    normal = [normal_entry(c, pak_size) for _ in range(normal_count)]
    handle.seek(base + directory_offset)
    directory = handle.read(directory_size)
    d = Cursor(directory)
    dir_count = d.number('i')
    if not 0 <= dir_count < 100000:
        raise ValueError('Invalid directory count')
    files = []
    for _ in range(dir_count):
        folder = d.string()
        count = d.number('i')
        if not 0 <= count <= expected_files:
            raise ValueError('Invalid files in directory')
        for _ in range(count):
            name, position = d.string(), d.number('i')
            if position == -2147483648:
                continue
            if position >= 0:
                record = compact_entry(encoded, position, pak_size)
            else:
                if not 0 <= -position - 1 < len(normal):
                    raise ValueError('Invalid noncompact entry reference')
                record = dict(normal[-position - 1])
            path = mount + folder.lstrip('/') + name
            record['path'] = path
            record['compression_name'] = 'None' if not record['compression_index'] else names[record['compression_index'] - 1] if record['compression_index'] <= len(names) else 'Unknown'
            files.append(record)
    if len(files) != expected_files:
        raise ValueError('File count mismatch')
    return {'pak': entry['name'], 'backup_offset': base, 'pak_size': pak_size,
            'mount': mount, 'file_count': len(files), 'compression_methods': names,
            'primary_hash_matches': hashlib.sha1(data).digest() == index_hash,
            'directory_hash_matches': hashlib.sha1(directory).digest() == directory_hash,
            'files': files}


def main():
    root = Path(__file__).resolve().parents[1] / 'resources' / 'backup-20261109111225'
    metadata = json.loads((root / 'resource-offsets.json').read_text(encoding='utf-8'))
    results, failures = [], []
    with (root / 'com.tencent.tmgp.dfm.tar.bak').open('rb') as handle:
        for entry in metadata['resources']:
            if entry.get('pak', {}).get('index_encrypted') is not False:
                continue
            try:
                results.append(parse_pack(handle, entry))
            except (ValueError, struct.error, UnicodeError, IndexError) as error:
                failures.append({'pak': entry['name'], 'error': str(error)})
    assets = [f for p in results for f in p['files']]
    summary = {'readable_paks': len(results), 'failures': failures, 'file_entries': len(assets),
               'unique_paths': len({f['path'] for f in assets}),
               'encrypted_payload_entries': sum(f['encrypted'] for f in assets),
               'compression': dict(collections.Counter(f['compression_name'] for f in assets)),
               'primary_hash_matches': sum(p['primary_hash_matches'] for p in results),
               'directory_hash_matches': sum(p['directory_hash_matches'] for p in results),
               'payloads_extracted': False}
    (root / 'plain-pak-assets.json').write_text(json.dumps({'summary': summary, 'paks': results}, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    interesting = sorted({f['path'] for f in assets if re.search(r'Cracked|Crypt|Encrypt|Aes|StaticMesh|/SM_|\.umap$', f['path'], re.I)})
    print(json.dumps({'interesting_asset_paths': interesting[:80], 'interesting_asset_path_count': len(interesting)}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
