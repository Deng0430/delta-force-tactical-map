"""Decode extracted PC packages and statically decompile selected PC Lua."""
from pathlib import Path as _WorkspacePath
import sys as _workspace_sys
_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))
from workspace_paths import APP_2D, APP_3D, CURATED, resource_path
import hashlib
import json
from pathlib import Path
import subprocess
import sys

from recover_pc_commander_config import PcTableDecoder, analyze_pc_commander, write_json
from read_plain_unreal_packages import read_properties

ROOT = Path(__file__).resolve().parents[1] / 'resources/pc-1.101.37119.18/named-commander-resources'
LUA_TOOLS = Path(str(APP_2D / 'tmp/pc-commander-deployment-recheck-20261110'))
sys.path.insert(0, str(LUA_TOOLS))
from adapt_lua_bytecode import function_bytes
from read_lua_constants import read_chunk


def decode_package(source):
    header = source.read_bytes()
    data = source.with_suffix('.uexp').read_bytes()
    package, fname, resolve = analyze_pc_commander.package_reader(header)
    decoder = PcTableDecoder(package, data, fname, resolve)
    failures = []
    for index, export in enumerate(package['exports'], 1):
        start = export['serial_offset'] - len(header)
        end = start + export['serial_size']
        assert 0 <= start <= end <= len(data) - 4
        export['object_path'] = resolve(index)
        export['super_path'] = resolve(export['super']) if export['super'] else None
        tags, stop = read_properties(data, start, end, fname, resolve)
        export['values'] = {}
        for tag in tags:
            try:
                export['values'][tag['name']] = decoder.value(tag, 0)
            except Exception as error:
                failures.append({'export': index, 'tag': tag, 'error': str(error)})
        export['native_offset'] = stop
        export['native_bytes'] = end - stop
    assert data.endswith(bytes.fromhex('c1832a9e'))
    return {**package, 'header_sha256': hashlib.sha256(header).hexdigest(),
            'payload_sha256': hashlib.sha256(data).hexdigest(), 'failures': failures,
            'unknown_fields': {str(k): v for k, v in decoder.unknown.items()}}


def main():
    manifest = json.loads((ROOT / 'extraction-manifest.json').read_text('utf-8'))
    output = ROOT / 'decoded-packages'
    output.mkdir(exist_ok=True)
    reports = []
    for entry in manifest.values():
        source = ROOT / entry['file']
        if source.suffix in ('.umap', '.uasset') and '/DataTables/' not in entry['path']:
            target = output / (source.stem + '.json')
            package = decode_package(source)
            package['source'] = entry
            write_json(target, package)
            reports.append({'path': entry['path'], 'output': target.relative_to(ROOT).as_posix(),
                            'exports': len(package['exports']), 'failures': package['failures'],
                            'unknown_fields': package['unknown_fields']})
            print(json.dumps({'asset': source.name, 'exports': len(package['exports']),
                              'failures': len(package['failures']), 'unknown': package['unknown_fields']}, ensure_ascii=False))
        if source.suffix != '.lua':
            continue
        destination = ROOT / 'decompiled-lua'
        destination.mkdir(exist_ok=True)
        adapted = destination / source.with_suffix('.luac').name
        chunk = read_chunk(source)
        header = bytearray(source.read_bytes()[:34])
        header[5] = 0
        adapted.write_bytes(bytes(header) + function_bytes(chunk['function']))
        result = subprocess.run(['java', '-cp', str(LUA_TOOLS / 'unluac-build'),
                                 'unluac.Main', str(adapted)], capture_output=True, timeout=30)
        target = destination / source.name
        if result.returncode == 0:
            target.write_bytes(result.stdout)
        reports.append({'path': entry['path'], 'sha256': entry['sha256'],
                        'returncode': result.returncode, 'output': target.relative_to(ROOT).as_posix(),
                        'error': result.stderr.decode('utf-8', 'replace')[:500]})
    write_json(ROOT / 'package-decode-report.json', reports)


if __name__ == '__main__':
    main()
