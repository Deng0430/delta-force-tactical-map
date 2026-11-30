"""Recover and audit named commander resources from the installed PC Paks."""
from pathlib import Path as _WorkspacePath
import sys as _workspace_sys
_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))
from workspace_paths import APP_2D, APP_3D, CURATED, resource_path
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import re
import sys
import tempfile

sys.dont_write_bytecode = True
PARSER_ROOT = Path(str(APP_2D / 'tmp/pc-commander-common-config-20261110'))
sys.path.insert(0, str(PARSER_ROOT))
import recover_common_tables as recovery
import analyze_pc_commander
from find_pc_commander_resources import native_decoder
from list_plain_pak_assets import Cursor


class PcTableDecoder(analyze_pc_commander.AuditDecoder):
    """Preserve the PC string-table text trailer and decode 64-bit values."""

    def atom(self, cursor, kind, end, depth=0):
        if kind in ('UInt64Property', 'Int64Property'):
            return cursor.number('Q' if kind == 'UInt64Property' else 'q')
        if kind == 'TextProperty':
            flags, history = cursor.number('I'), cursor.number('b')
            if history == 0:
                return {'flags': flags, 'namespace': cursor.string(),
                        'key': cursor.string(), 'text': cursor.string()}
            if history == -1:
                return {'flags': flags, 'text': cursor.string() if cursor.number('i') else ''}
            if history == 11:
                return {'flags': flags, 'string_table': self.fname(cursor),
                        'key': cursor.string(), 'pc_trailer_uint32': cursor.number('I')}
            raise ValueError('Unsupported nested text history ' + str(history))
        return super().atom(cursor, kind, end, depth)

    def value(self, tag, depth):
        cursor = Cursor(self.data, tag['data_offset'])
        end = cursor.pos + tag['size']
        if tag['type'] == 'TextProperty' and self.data[cursor.pos + 4] == 11:
            flags, history = cursor.number('I'), cursor.number('b')
            result = {'flags': flags, 'history': history, 'string_table': self.fname(cursor),
                      'key': cursor.string()}
            if cursor.pos != end:
                assert end - cursor.pos == 4
                result['pc_trailer_uint32'] = cursor.number('I')
            assert cursor.pos == end
            return result
        if tag['type'] in ('UInt64Property', 'Int64Property'):
            result = cursor.number('Q' if tag['type'] == 'UInt64Property' else 'q')
            assert cursor.pos == end
            return result
        if tag['type'] == 'StructProperty' and tag.get('struct') == 'SoftClassPath':
            result = self.soft(cursor)
            assert cursor.pos == end
            return result
        if tag['type'] == 'StructProperty' and tag.get('struct') == 'Box2D':
            result = {'min': [cursor.number('f'), cursor.number('f')],
                      'max': [cursor.number('f'), cursor.number('f')],
                      'is_valid': bool(cursor.number('B'))}
            assert cursor.pos == end
            return result
        if tag['type'] == 'StructProperty' and tag.get('struct') == 'MovieSceneFrameRange':
            result = {}
            for bound in ('lower', 'upper'):
                kind, frame = cursor.number('B'), cursor.number('i')
                assert kind in (0, 1, 2)
                result[bound] = {'type': ('exclusive', 'inclusive', 'open')[kind], 'frame': frame}
            assert cursor.pos == end
            return result
        if tag['type'] == 'ArrayProperty' and tag['inner_type'] == 'StructProperty' and tag['size'] > 4:
            count = cursor.number('i')
            self.fname(cursor)
            inner_kind = self.fname(cursor)
            inner_size, index = cursor.number('i'), cursor.number('i')
            native = self.fname(cursor)
            cursor.read(16)
            guid = cursor.number('B')
            if native == 'FrameNumber':
                assert 0 <= count <= 100000
                assert inner_kind == 'StructProperty' and index == guid == 0
                assert cursor.pos + inner_size == end and inner_size == count * 4
                result = [cursor.number('i') for _ in range(count)]
                assert cursor.pos == end
                return result
        if tag['type'] == 'SetProperty':
            assert cursor.number('i') == 0
            count = cursor.number('i')
            assert 0 <= count <= 100000
            result = [self.atom(cursor, tag['inner_type'], end, depth) for _ in range(count)]
            assert cursor.pos == end
            return result
        if tag['type'] in ('MulticastSparseDelegateProperty', 'MulticastInlineDelegateProperty'):
            count = cursor.number('i')
            assert 0 <= count <= 100000
            result = [{'object': self.resolve(cursor.number('i')), 'function': self.fname(cursor)}
                      for _ in range(count)]
            assert cursor.pos == end
            return result
        if tag['type'] == 'FieldPathProperty':
            count = cursor.number('i')
            assert 0 <= count <= 100000
            result = {'path': [self.fname(cursor) for _ in range(count)],
                      'owner': self.resolve(cursor.number('i'))}
            assert cursor.pos == end
            return result
        return super().value(tag, depth)


analyze_pc_commander.AuditDecoder = PcTableDecoder


TABLES = (
    'DataTableAssetInfo|CSV2Datatable|MapInfo|MapInfo_FrontEnd|MapConfig|'
    'MapPakSelectorTable|GlobalConstTable|CommanderParameter|CommanderActivity|'
    'BreakthroughRebornConfig(?:ByTag)?Table(?:_CombinationTable)?|'
    'BreakthroughOutToInGameMapIDTable|BreakthroughSpawnAreaAlterScoreListTable|'
    'BreakthroughVehicleGameplayTable|RedeployCommanderConfigTable|'
    '(?:VehicleSpawner|StandardSpawner|ActivitySpawner|CampSpawner)CommonInfoOf(?:Template|Vehicle)Table|'
    'BreakthroughVehicleSpawnerInfo|BattleFieldVehicleInfo_New|'
    'CommanderVehicleDeployLockTable|BattleFieldCommanderRankSkillTable|'
    'BreakthroughTable(?:Extra)?(?:_CombinationTable)?|'
    'BreakthroughVehicleSpawnerTable(?:_CombinationTable)?|'
    'BreakthroughIngameBalanceTable|BreakthroughAirDropVehicleLimitTable|'
    'RankSkillConfig|RankSkillTagconfig|DamageEventTable'
)
DEFAULT_PATTERN = r'/(?:' + TABLES + r')\.(?:uasset|uexp)$'


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path('D:/Delta Force/Delta Force'))
    parser.add_argument('--output', type=Path, default=Path('resources/pc-1.101.37119.18/named-commander-resources'))
    parser.add_argument('--pak-pattern', default='.')
    parser.add_argument('--extract-pattern', default=DEFAULT_PATTERN)
    parser.add_argument('--decode-tables', action='store_true')
    args = parser.parse_args()
    root, output = args.root.resolve(), args.output.resolve()
    if output == root or root in output.parents:
        raise ValueError('Extraction output must be outside the game installation')
    output.mkdir(parents=True, exist_ok=True)
    keys = recovery.load_keys()
    recovery.WORK = output
    recovery.TARGET = re.compile('.')
    recovery.decompress_oodle = native_decoder(root)
    selection = re.compile(args.extract_pattern, re.I)
    pak_pattern = re.compile(args.pak_pattern, re.I)
    manifest_path = output / 'extraction-manifest.json'
    manifest = json.loads(manifest_path.read_text('utf-8')) if manifest_path.exists() else {}
    summary = {'source_root': str(root), 'source_platform': 'PC installation',
               'pak_pattern': args.pak_pattern, 'extract_pattern': args.extract_pattern,
               'paks': [], 'failures': []}
    with tempfile.TemporaryDirectory(dir=output, prefix='unpack-') as temporary:
        for path in sorted((root / 'DeltaForce').rglob('*.pak')):
            if not pak_pattern.search(path.name):
                continue
            relative = path.relative_to(root).as_posix()
            stat = path.stat()
            pak = {'name': relative, 'offset': 0, 'size_bytes': stat.st_size, 'container': 'PC_installation'}
            cache_name = hashlib.sha256(relative.encode()).hexdigest()[:20] + '.json.gz'
            cache_path = output / 'indexes' / cache_name
            cache_path.parent.mkdir(exist_ok=True)
            try:
                with path.open('rb') as handle:
                    key = None
                    if cache_path.exists():
                        with gzip.open(cache_path, 'rt', encoding='utf-8') as cached:
                            index = json.load(cached)
                        if index['pak_bytes'] != stat.st_size or index['source_mtime_ns'] != stat.st_mtime_ns:
                            raise ValueError('Installed Pak changed since cached index')
                    else:
                        index, key = recovery.read_index(handle, pak, keys)
                        index['source_mtime_ns'] = stat.st_mtime_ns
                        with gzip.open(cache_path, 'wt', encoding='utf-8') as cached:
                            json.dump(index, cached, ensure_ascii=False)
                    selected = [item for item in index['matches'] if selection.search(item['path'])]
                    extracted = []
                    for entry in selected:
                        identity = relative + '|' + entry['path']
                        previous = manifest.get(identity)
                        if previous:
                            recovered = output / previous['file']
                            if recovered.exists() and hashlib.sha256(recovered.read_bytes()).hexdigest() == previous['sha256']:
                                extracted.append(previous)
                                continue
                        if key is None and index['index_encrypted']:
                            verified, key = recovery.read_index(handle, pak, keys)
                            assert verified['primary_sha256'] == index['primary_sha256']
                        recovered = recovery.extract_file(handle, pak, index, entry, key, Path(temporary))
                        recovered.update(pak=relative, source_platform='PC installation')
                        manifest[identity] = recovered
                        extracted.append(recovered)
                summary['paks'].append({k: index[k] for k in (
                    'pak', 'pak_bytes', 'file_count', 'primary_sha1_verified', 'directory_sha1_verified',
                    'primary_sha256', 'directory_sha256', 'source_mtime_ns')})
                summary['paks'][-1].update(index_file=cache_path.relative_to(output).as_posix(),
                                           selected_files=len(selected))
                if selected or len(summary['paks']) % 25 == 0:
                    print(json.dumps({'pak': path.name, 'verified_paks': len(summary['paks']),
                                      'files': index['file_count'], 'selected': len(selected)}, ensure_ascii=False), flush=True)
                write_json(manifest_path, manifest)
            except Exception as error:
                failure = {'pak': relative, 'error': str(error), 'error_type': type(error).__name__}
                summary['failures'].append(failure)
                print(json.dumps(failure, ensure_ascii=False), flush=True)
    summary_name = 'index-audit-summary.json' if args.pak_pattern == '.' else 'last-extraction-summary.json'
    write_json(output / summary_name, summary)
    if args.decode_tables:
        tables = []
        for entry in manifest.values():
            if not entry['path'].endswith('.uasset') or '/DataTables/' not in entry['path']:
                continue
            result = {key: entry[key] for key in ('pak', 'path', 'file', 'source_platform')}
            try:
                result.update(recovery.decode_table(output / entry['file']))
            except Exception as error:
                result.update(error=str(error), error_type=type(error).__name__)
            tables.append(result)
            print(json.dumps({'table': entry['path'], 'rows': result.get('row_count'),
                              'unknown': result.get('unknown_fields'), 'error': result.get('error')}, ensure_ascii=False), flush=True)
        write_json(output / 'decoded-tables.json', tables)
    print(json.dumps({'verified_paks': len(summary['paks']), 'index_failures': len(summary['failures']),
                      'recovered_files_total': len(manifest)}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
