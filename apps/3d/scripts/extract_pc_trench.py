"""Read named PC Retrowar scene/mesh assets without changing the installation.

Uses the already-configured public resource-key reader. Keys never enter output
manifests. Every recovered payload must match a Pak entry hash. This extractor
does not load the game or inspect running processes.
"""
from pathlib import Path as _WorkspacePath
import sys as _workspace_sys
_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))
from workspace_paths import APP_2D, APP_3D, CURATED, resource_path
import argparse
import collections
import gzip
import hashlib
import json
from pathlib import Path
import re
import shutil
import struct
import sys
import time
import zlib

import numpy as np

from project_paths import PROJECT_ROOT, RESOURCES
from find_pc_commander_resources import native_decoder
from read_plain_unreal_packages import read_package, read_properties
from scan_deltaforce_pak_records import read_record


GAME = Path('D:/Delta Force/Delta Force')
CACHE = RESOURCES / 'pc-1.101.37119.18/named-commander-resources/indexes'
OUT = RESOURCES / 'pc-1.101.37119.18/maps/trench'
PARSER = Path(str(APP_2D / 'tmp/pc-commander-common-config-20261110'))
MAP_PREFIX = '../../../DeltaForce/Content/Maps/BuildMaps_HD/Retrowar/'
SCENE_GROUPS = {'BigMeshGroup', 'MidMeshGroup', 'SmallMeshGroup', 'Landmark', 'Room',
                'Default', 'POIResident', 'Decorations', 'Decorations_HQ'}
RENDER_EXTENSIONS = ('.uasset', '.uexp', '.ubulk', '.uptnl')


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def source_path(reference):
    package = reference.split('.', 1)[0]
    if not package.startswith('/Game/'):
        return None
    return '../../../DeltaForce/Content/' + package[6:]


def priority(pak):
    name = Path(pak).name
    m = re.search(r'pak-(\d+)-(\d+)-', name)
    return (int(bool(name.endswith('_P.pak'))), int(m[1]) if m else 0, int(m[2]) if m else 0, pak)


class Assets:
    def __init__(self):
        sys.path.insert(0, str(PARSER))
        import recover_common_tables as reader
        self.reader = reader
        self.keys = reader.load_keys()
        self.reader.TARGET = re.compile('.')
        self.oodle = native_decoder(GAME)
        self.files = sorted(CACHE.glob('*.json.gz'))
        if len(self.files) != 232:
            raise ValueError('The verified PC named-index cache is incomplete')
        self.entries = {}
        self.paks = {}
        self.verified = {}
        self.manifest_path = OUT / 'extraction-manifest.json'
        self.manifest = json.loads(self.manifest_path.read_text('utf-8')) if self.manifest_path.exists() else {}

    def lookup(self, wanted=None, prefix=None):
        wanted = {p.casefold() for p in wanted} if wanted else None
        for file in self.files:
            with gzip.open(file, 'rt', encoding='utf-8') as handle:
                index = json.load(handle)
            relevant = [e for e in index['matches'] if (e['path'].casefold() in wanted if wanted is not None
                                                       else e['path'].casefold().startswith(prefix.casefold()))]
            if not relevant:
                continue
            path = GAME / index['pak']
            stat = path.stat()
            if index['pak_bytes'] != stat.st_size or index['source_mtime_ns'] != stat.st_mtime_ns:
                raise ValueError('Installed PC Pak differs from its validated cached index: ' + index['pak'])
            self.paks[index['pak']] = {k: v for k, v in index.items() if k != 'matches'}
            for entry in relevant:
                key = entry['path'].casefold()
                prior = self.entries.get(key)
                if prior is None or priority(index['pak']) > priority(prior['pak']):
                    self.entries[key] = dict(entry, pak=index['pak'])

    def package_files(self, references):
        desired = []
        for reference in references:
            path = source_path(reference)
            if path:
                desired.extend(path + suffix for suffix in RENDER_EXTENSIONS)
        missing = [p for p in desired if p.casefold() not in self.entries]
        if missing:
            self.lookup(wanted=missing)
        return [self.entries[p.casefold()] for p in desired if p.casefold() in self.entries]

    def verify_pak(self, name):
        if name not in self.verified:
            path = GAME / name
            with path.open('rb') as handle:
                index, key = self.reader.read_index(handle, dict(name=name, offset=0, size_bytes=path.stat().st_size,
                                                                container='PC_installation'), self.keys)
            if index['primary_sha256'] != self.paks[name]['primary_sha256']:
                raise ValueError('Live PC index does not match its cached validated version')
            self.verified[name] = (index, key)
        return self.verified[name]

    def extract(self, entry):
        name = entry['path']
        identity = name.casefold()
        old = self.manifest.get(identity)
        if old:
            path = OUT / old['file']
            if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == old['sha256']:
                return path
            raise ValueError('Refusing to overwrite a changed recovered PC asset: ' + name)
        index, key = self.verify_pak(entry['pak'])
        with (GAME / entry['pak']).open('rb') as handle:
            record = read_record(handle, entry['offset'], entry['offset'], index['pak_bytes'])
            for field in ('packed_bytes', 'unpacked_bytes', 'encrypted', 'compression_index', 'header_size'):
                if record[field] != entry[field]:
                    raise ValueError('Pak entry/body disagreement: ' + field)
            if record['unpacked_bytes'] > 512 * 1024 ** 2:
                raise ValueError('Single asset exceeds the bounded extraction limit')
            handle.seek(record['offset'] + record['header_size'])
            raw = handle.read(record['storage_bytes'])
            if len(raw) != record['storage_bytes']:
                raise ValueError('Incomplete source read')
            if not record['compression_index']:
                packed = self.reader.decrypt(raw, key, index['xor_byte']) if record['encrypted'] else raw
                packed = packed[:record['packed_bytes']]
                output = packed
            else:
                method = index['compression_methods'][record['compression_index'] - 1]
                chunks, packed_chunks = [], []
                remaining = record['unpacked_bytes']
                for offset, length in record['blocks']:
                    handle.seek(record['offset'] + offset)
                    block = handle.read((length + 15) // 16 * 16 if record['encrypted'] else length)
                    if record['encrypted']:
                        block = self.reader.decrypt(block, key, index['xor_byte'])[:length]
                    expected = min(record['compression_block_size'], remaining)
                    decoded = zlib.decompress(block) if method == 'Zlib' else self.oodle(block, expected) if method == 'Oodle' else None
                    if decoded is None or len(decoded) != expected:
                        raise ValueError('Unsupported compression or decoded block length mismatch')
                    packed_chunks.append(block)
                    chunks.append(decoded)
                    remaining -= len(decoded)
                output, packed = b''.join(chunks), b''.join(packed_chunks)
            if len(output) != record['unpacked_bytes']:
                raise ValueError('Unpacked asset length mismatch')
            evidence = dict(stored_sha1_matches=hashlib.sha1(raw[:record['packed_bytes']]).hexdigest() == record['content_hash_sha1'],
                            decrypted_packed_sha1_matches=hashlib.sha1(packed).hexdigest() == record['content_hash_sha1'],
                            unpacked_sha1_matches=hashlib.sha1(output).hexdigest() == record['content_hash_sha1'])
            if not any(evidence.values()):
                raise ValueError('Pak content SHA-1 failed')
        token = hashlib.sha256(name.rsplit('.', 1)[0].casefold().encode()).hexdigest()[:20]
        path = OUT / 'raw' / token / ('asset' + Path(name).suffix)
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists():
            raise ValueError('Unknown recovered output already exists')
        path.write_bytes(output)
        self.manifest[identity] = dict(path=name, file=path.relative_to(OUT).as_posix(), pak=entry['pak'],
                                      bytes=len(output), sha256=hashlib.sha256(output).hexdigest(),
                                      offset=record['offset'], encrypted=record['encrypted'], **evidence)
        return path

    def checkpoint(self):
        write_json(self.manifest_path, self.manifest)

    def extract_entries(self, entries, label):
        entries = {e['path'].casefold(): e for e in entries}
        needed = sum(e['unpacked_bytes'] for k, e in entries.items() if k not in self.manifest)
        if shutil.disk_usage(OUT).free < needed * 1.15 + 2 * 1024 ** 3:
            raise ValueError('Insufficient free space for this bounded extraction batch')
        print('EXTRACT', label, 'files', len(entries), 'new_bytes', needed, flush=True)
        try:
            for i, entry in enumerate(entries.values(), 1):
                self.extract(entry)
                if i % 100 == 0:
                    self.checkpoint()
                    print('PROGRESS', label, i, '/', len(entries), flush=True)
        finally:
            self.checkpoint()


def decode_scene(header, payload, asset_path):
    a, b = header.read_bytes(), payload.read_bytes()
    package, fname, resolve = read_package(a)
    expected = max(e['serial_offset'] + e['serial_size'] for e in package['exports']) - len(a) + 4
    if len(b) != expected or not b.endswith(b'\xc1\x83\x2a\x9e'):
        raise ValueError('Named scene header/export bounds disagree')
    package.update(asset_path=asset_path, header_file=header.relative_to(OUT).as_posix(),
                   export_file=payload.relative_to(OUT).as_posix(), verified_export_pair=True)
    failures = []
    for i, export in enumerate(package['exports'], 1):
        start = export['serial_offset'] - len(a)
        try:
            props, stop = read_properties(b, start, start + export['serial_size'], fname, resolve)
            export.update(properties=props, native_offset=stop)
        except (ValueError, IndexError, UnicodeError, struct.error) as error:
            export['properties'] = []
            failures.append(dict(export=i, error=str(error), class_name=export['class']))
    package['property_failures'] = failures
    return package


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage', choices=('scenes', 'meshes'), default='scenes')
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    assets = Assets()
    assets.lookup(prefix=MAP_PREFIX)
    print('MAP_CATALOG', len(assets.entries), 'PC Retrowar files', flush=True)
    if args.stage == 'scenes':
        entries = []
        for entry in assets.entries.values():
            path = entry['path']
            relative = path[len(MAP_PREFIX):]
            parts = relative.split('/')
            group = parts[1] if len(parts) > 1 and parts[0] == 'Runtime' else None
            if (group in SCENE_GROUPS and Path(path).suffix in ('.umap', '.uexp')) or (
                    group == 'LandscapeCDLOD' and (('/Asset/' in path and Path(path).suffix in ('.uasset', '.uexp'))
                                                  or path.endswith(('/LandscapeCDLOD.umap', '/LandscapeCDLOD.uexp')))):
                entries.append(entry)
        assets.extract_entries(entries, 'named PC scene and terrain')
        packages = []
        for entry in entries:
            if not entry['path'].endswith('.umap'):
                continue
            header = assets.extract(entry)
            body_entry = assets.entries[(entry['path'][:-5] + '.uexp').casefold()]
            packages.append(decode_scene(header, assets.extract(body_entry), entry['path']))
        write_json(OUT / 'scene-packages.json', dict(source_platform='PC', map='堑壕战', world='Retrowar',
                                                    packages=packages, scene_groups=sorted(SCENE_GROUPS),
                                                    scope='Base visual near-scene groups; no mode/damage-state overlays or proxies'))
        refs = collections.Counter(t['value'].split('.')[0] for p in packages for e in p['exports']
                                   for t in e.get('properties', []) if t['name'] == 'StaticMesh' and t.get('value', '').startswith('/Game/'))
        write_json(OUT / 'mesh-references.json', dict(refs))
        print('SCENES_DONE', len(packages), 'packages;', len(refs), 'unique referenced meshes;',
              sum(len(p['property_failures']) for p in packages), 'property errors', flush=True)
    else:
        references = json.loads((OUT / 'mesh-references.json').read_text('utf-8'))
        entries = assets.package_files(references)
        existing = {e['path'].casefold() for e in entries}
        missing = [p for r in references if (p := source_path(r)) and (p + '.uasset').casefold() not in existing]
        write_json(OUT / 'mesh-extraction-plan.json', dict(unique_mesh_references=len(references),
                                                         files=len(entries), bytes=sum(e['unpacked_bytes'] for e in entries),
                                                         missing_package_headers=missing))
        assets.extract_entries(entries, 'referenced PC mesh assets')
        print('MESH_EXTRACTION_DONE', len(entries), 'files; missing', len(missing), flush=True)


if __name__ == '__main__':
    main()
