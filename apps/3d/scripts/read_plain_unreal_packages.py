"""Read UE4.26/DeltaForce package metadata and tagged properties, never code.

Works only on already decompressed plaintext resources. Pairing the following
export record requires exact serial bounds, total size, and the UE end marker.
"""
import collections
import json
from pathlib import Path
import struct

from list_plain_pak_assets import Cursor


ROOT = Path(__file__).resolve().parents[1] / 'resources' / 'backup-20261109111225'


def read_package(data):
    c = Cursor(data)
    if c.number('I') != 0x9e2a83c1 or c.number('i') != -7 * 659:
        raise ValueError('Not the supported DeltaForce package format')
    ue3, ue4, licensee = c.number('i'), c.number('i'), c.number('i')
    if ue4 != 522:
        raise ValueError(f'Unsupported version {ue4}')
    custom_count = c.number('i')
    if not 0 <= custom_count <= 256:
        raise ValueError('Invalid custom version count')
    c.read(custom_count * 20)
    header_size = c.number('i')
    folder = c.string()
    flags = c.number('I')
    if not flags & 0x80000000:
        raise ValueError('Editor-only filtering not supported in this bounded reader')
    name_count, name_offset = c.number('i'), c.number('i')
    c.read(8)  # gatherable text table
    export_count, export_offset = c.number('i'), c.number('i')
    import_count, import_offset = c.number('i'), c.number('i')
    depends_offset = c.number('i')
    if header_size != len(data) or not 0 <= name_count <= 200000 or not 0 <= import_count <= 200000 or not 0 <= export_count <= 200000:
        raise ValueError('Invalid package bounds')
    if import_count and import_offset + import_count * 28 > len(data):
        raise ValueError('Import table outside package')
    if export_count and export_offset + export_count * 104 > len(data):
        raise ValueError('Export table outside package')
    c.pos = name_offset
    names = []
    for _ in range(name_count):
        names.append(c.string())
        c.read(4)  # case preserving and non-case-preserving hashes

    def fname(cur):
        idx, number = cur.number('i'), cur.number('i')
        if not 0 <= idx < len(names) or not 0 <= number < 2**31:
            raise ValueError(f'Invalid FName at {cur.pos - 8}: index={idx}/{len(names)}, number={number}')
        return names[idx] + (f'_{number - 1}' if number else '')

    c.pos = import_offset
    imports = []
    for _ in range(import_count):
        imports.append({'class_package': fname(c), 'class': fname(c),
                        'outer': c.number('i'), 'name': fname(c)})
    c.pos = export_offset
    exports = []
    for _ in range(export_count):
        begin = c.pos
        item = {'class_index': c.number('i'), 'super': c.number('i'),
                'template': c.number('i'), 'outer': c.number('i'), 'name': fname(c),
                'object_flags': c.number('I'), 'serial_size': c.number('q'), 'serial_offset': c.number('q')}
        if item['serial_size'] < 0 or item['serial_offset'] < header_size:
            raise ValueError('Invalid export serial bounds')
        c.read(104 - (c.pos - begin))
        exports.append(item)

    def resolve(index, seen=None):
        if not index:
            return 'None'
        seen = set() if seen is None else seen
        if index in seen:
            raise ValueError('Cyclic object reference')
        seen.add(index)
        seq, n = (imports, -index - 1) if index < 0 else (exports, index - 1)
        if not 0 <= n < len(seq):
            raise ValueError('Invalid object reference')
        obj = seq[n]
        parent = resolve(obj['outer'], seen)
        return (parent + '.' if parent != 'None' else '') + obj['name']

    for idx, item in enumerate(imports):
        item['path'] = resolve(-idx - 1)
    for item in exports:
        item['class'] = resolve(item['class_index'])
    package = {'ue4_version': ue4, 'licensee_version': licensee,
               'header_size': header_size, 'package_flags': flags, 'is_map': bool(flags & 0x20000),
               'name_count': name_count, 'names': names, 'imports': imports, 'exports': exports}
    return package, fname, resolve


def read_properties(data, start, end, fname, resolve):
    c = Cursor(data, start)
    result = []
    for _ in range(2000):
        if c.pos >= end:
            raise ValueError('No property terminator within export')
        name = fname(c)
        if name == 'None':
            return result, c.pos
        kind, size, array_index = fname(c), c.number('i'), c.number('i')
        if size < 0 or size > end - c.pos or not 0 <= array_index < 100000:
            raise ValueError('Invalid property bounds')
        tag = {'name': name, 'type': kind, 'size': size, 'array_index': array_index}
        if kind == 'StructProperty':
            tag['struct'] = fname(c)
            c.read(16)
        elif kind == 'BoolProperty':
            tag['value'] = bool(c.number('B'))
        elif kind in ('ByteProperty', 'EnumProperty'):
            tag['enum'] = fname(c)
        elif kind in ('ArrayProperty', 'SetProperty'):
            tag['inner_type'] = fname(c)
        elif kind == 'MapProperty':
            tag['key_type'], tag['value_type'] = fname(c), fname(c)
        has_guid = c.number('B')
        if has_guid not in (0, 1):
            raise ValueError('Invalid property GUID flag')
        if has_guid:
            c.read(16)
        body_start = c.pos
        if body_start + size > end:
            raise ValueError('Property extends outside export')
        if kind in ('ObjectProperty', 'InterfaceProperty') and size == 4:
            tag['reference_index'] = c.number('i')
            tag['value'] = resolve(tag['reference_index'])
        elif kind == 'NameProperty' and size == 8:
            tag['value'] = fname(c)
        elif kind == 'FloatProperty' and size == 4:
            tag['value'] = c.number('f')
        elif kind in ('IntProperty', 'UInt32Property') and size == 4:
            tag['value'] = c.number('i')
        elif kind == 'StructProperty' and tag['struct'] in ('Vector', 'EncVector', 'Rotator') and size == 12:
            tag['value'] = [c.number('f') for _ in range(3)]
        elif kind == 'StructProperty' and tag['struct'] == 'Quat' and size == 16:
            tag['value'] = [c.number('f') for _ in range(4)]
        elif kind == 'StructProperty' and tag['struct'] == 'Vector4' and size == 16:
            tag['value'] = [c.number('f') for _ in range(4)]
        elif kind == 'StructProperty' and tag['struct'] == 'IntPoint' and size == 8:
            tag['value'] = [c.number('i') for _ in range(2)]
        elif kind == 'StrProperty':
            tag['value'] = c.string()
        tag['data_offset'] = body_start
        c.pos = body_start + size
        result.append(tag)
    raise ValueError('Property count exceeded')


def main():
    directory = ROOT / 'plain-chunk82'
    report = json.loads((directory / 'report.json').read_text(encoding='utf-8'))
    by_record = {r['record']: r for r in report['records'] if 'error' not in r}
    packages, failures, property_failures = [], [], []
    for item in report['records']:
        if not item.get('starts_with_unreal_package_tag'):
            continue
        try:
            package, fname, resolve = read_package((directory / item['output']).read_bytes())
            package.update({'record': item['record'], 'source': item['output']})
            maximum = max((e['serial_offset'] + e['serial_size'] for e in package['exports']), default=package['header_size'])
            package['expected_export_bytes'] = maximum - package['header_size'] + 4
            # Lexical file order puts .uexp BEFORE .umap but AFTER .uasset.
            adjacent = [by_record.get(item['record'] + (-1 if package['is_map'] else 1))]
            matches = [r for r in adjacent if r and r.get('ends_with_unreal_package_tag') and r['bytes'] == package['expected_export_bytes']]
            next_record = matches[0] if len(matches) == 1 else None
            package['export_pair_verified'] = next_record is not None
            if package['export_pair_verified']:
                package['export_source'] = next_record['output']
                payload = (directory / next_record['output']).read_bytes()
                for number, export in enumerate(package['exports']):
                    start = export['serial_offset'] - package['header_size']
                    try:
                        props, end = read_properties(payload, start, start + export['serial_size'], fname, resolve)
                        export['properties'] = props
                        export['native_offset'] = end
                    except (ValueError, IndexError, struct.error) as error:
                        property_failures.append({'record': item['record'], 'export': number, 'class': export['class'], 'error': str(error)})
            packages.append(package)
        except (ValueError, IndexError, UnicodeError, struct.error) as error:
            failures.append({'record': item['record'], 'error': str(error)})
    summary = {'plaintext_headers': len(packages), 'maps': sum(p['is_map'] for p in packages),
               'package_errors': len(failures), 'verified_export_pairs': sum(p['export_pair_verified'] for p in packages),
               'exports': sum(len(p['exports']) for p in packages), 'property_errors': len(property_failures),
               'classes': dict(collections.Counter(e['class'] for p in packages for e in p['exports']))}
    (directory / 'package-metadata.json').write_text(json.dumps({'summary': summary, 'packages': packages,
             'package_errors': failures, 'property_errors': property_failures}, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({**summary, 'classes': dict(collections.Counter(summary['classes']).most_common(20))}, ensure_ascii=False, indent=2))
    print(json.dumps({'package_error_examples': failures[:3], 'property_error_examples': property_failures[:3]}, indent=2))
    components = [{'record': p['record'], 'name': e['name'], 'class': e['class'],
                   'properties': [v for v in e.get('properties', []) if v['name'] in ('StaticMesh', 'RelativeLocation', 'RelativeRotation', 'RelativeScale3D', 'AttachParent')]}
                  for p in packages for e in p['exports'] if 'StaticMeshComponent' in e['class']]
    print(json.dumps({'component_count': len(components), 'examples': components[:4]}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
