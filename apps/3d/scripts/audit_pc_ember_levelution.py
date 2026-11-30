"""Verify the installed-PC C1 destruction event and its referenced respawn areas."""
import hashlib
import json
import struct
from pathlib import Path

import numpy as np

from inspect_cracked_detail import component_matrix
from list_plain_pak_assets import Cursor
from read_plain_unreal_packages import read_properties
from recover_pc_commander_config import analyze_pc_commander, write_json

WORKSPACE = Path(__file__).resolve().parents[1]
ROOT = WORKSPACE / 'resources/pc-1.101.37119.18/named-commander-resources'
OUTPUT = WORKSPACE / 'resources/pc-1.101.37119.18/ember-commander-audit'


class SequenceBytecode:
    """Decode the Kismet tokens used by this sequence, rejecting other tokens."""

    def __init__(self, data, start, end, fname, resolve):
        self.cursor = Cursor(data, start)
        self.end, self.fname, self.resolve = end, fname, resolve
        self.memory_offset = 0

    def number(self, kind):
        size = struct.calcsize('<' + kind)
        assert self.cursor.pos + size <= self.end
        self.memory_offset += size
        return self.cursor.number(kind)

    def object(self):
        value = self.resolve(self.number('i'))
        self.memory_offset += 4  # UObject pointers occupy eight bytes in the VM.
        return value

    def field(self):
        start = self.cursor.pos
        count = self.cursor.number('i')
        assert 0 <= count <= 16
        names = [self.fname(self.cursor) for _ in range(count)]
        owner = self.resolve(self.cursor.number('i'))
        assert start < self.cursor.pos <= self.end
        self.memory_offset += 8  # Serialized FFieldPath resolves to an FProperty pointer.
        return {'owner': owner, 'path': names}

    def expression(self):
        file_offset, memory_offset = self.cursor.pos, self.memory_offset
        token = self.number('B')
        result = {'payload_offset': file_offset, 'vm_offset': memory_offset}
        if token == 0x00:
            result.update(op='EX_LocalVariable', field=self.field())
        elif token == 0x04:
            result.update(op='EX_Return', value=self.expression())
        elif token == 0x06:
            result.update(op='EX_Jump', target_vm_offset=self.number('I'))
        elif token in (0x0b, 0x16, 0x27, 0x28, 0x53):
            names = {0x0b: 'EX_Nothing', 0x16: 'EX_EndFunctionParms',
                     0x27: 'EX_True', 0x28: 'EX_False', 0x53: 'EX_EndOfScript'}
            result['op'] = names[token]
        elif token == 0x19:
            result['op'] = 'EX_Context'
            result['receiver'] = self.expression()
            result['skip_vm_bytes'] = self.number('I')
            result['result_field'] = self.field()
            call_start = self.memory_offset
            result['expression'] = self.expression()
            assert self.memory_offset - call_start == result['skip_vm_bytes']
        elif token in (0x1c, 0x46):
            result['op'] = 'EX_FinalFunction' if token == 0x1c else 'EX_LocalFinalFunction'
            result['function'] = self.object()
            arguments = []
            while True:
                argument = self.expression()
                if argument['op'] == 'EX_EndFunctionParms':
                    break
                arguments.append(argument)
            result['arguments'] = arguments
        elif token == 0x1d:
            result.update(op='EX_IntConst', value=self.number('i'))
        elif token == 0x4e:
            result.update(op='EX_ComputedJump', value=self.expression())
        elif token == 0x64:
            result['op'] = 'EX_LetValueOnPersistentFrame'
            result['destination'] = self.field()
            result['value'] = self.expression()
        else:
            raise ValueError(f'Unsupported Kismet token {token:#x} at {file_offset}')
        return result


def decode_sequence_functions(package):
    source = ROOT / package['source']['file']
    header, payload = source.read_bytes(), source.with_suffix('.uexp').read_bytes()
    assert hashlib.sha256(header).hexdigest() == package['header_sha256']
    assert hashlib.sha256(payload).hexdigest() == package['payload_sha256']
    _, fname, resolve = analyze_pc_commander.package_reader(header)
    functions = []
    for index, export in enumerate(package['exports'], 1):
        if export['class'] != '/Script/CoreUObject.Function':
            continue
        start = export['native_offset']
        # These functions have a 12-byte UFunction footer after their script.
        end = start + export['native_bytes'] - 12
        assert payload[end - 1] == 0x53
        candidates = []
        for at in range(start, end - 8):
            vm_size, stored_size = struct.unpack_from('<ii', payload, at)
            if stored_size != end - at - 8 or not 0 < vm_size <= 10000:
                continue
            decoder = SequenceBytecode(payload, at + 8, end, fname, resolve)
            instructions = []
            try:
                while decoder.cursor.pos < end:
                    instructions.append(decoder.expression())
                assert decoder.cursor.pos == end and decoder.memory_offset == vm_size
                assert instructions[-1]['op'] == 'EX_EndOfScript'
            except (AssertionError, ValueError, IndexError, struct.error):
                continue
            candidates.append((at + 8, vm_size, stored_size, instructions))
        assert len(candidates) == 1, (export['name'], len(candidates))
        script_start, vm_size, stored_size, instructions = candidates[0]
        offsets = {item['vm_offset'] for item in instructions}
        assert all(item['target_vm_offset'] in offsets for item in instructions if item['op'] == 'EX_Jump')
        functions.append({
            'export_index': index, 'object_path': export['object_path'],
            'payload_script_offset': script_start, 'stored_script_bytes': stored_size,
            'vm_script_bytes': vm_size,
            'bytecode_sha256': hashlib.sha256(payload[script_start:end]).hexdigest(),
            'bytecode_location_validation': 'unique_length_candidate_with_complete_token_decode_and_matching_VM_size',
            'all_script_tokens_and_sizes_verified': True,
            'instructions': instructions,
        })
    assert len(functions) == 5
    ubergraph = functions[0]
    assert ubergraph['object_path'] == 'SequenceDirector_C.ExecuteUbergraph_SequenceDirector'
    by_offset = {instruction['vm_offset']: instruction for instruction in ubergraph['instructions']}
    for function in functions[1:]:
        calls = [i for i in function['instructions'] if i['op'] == 'EX_LocalFinalFunction']
        assert len(calls) == 1 and calls[0]['function'] == ubergraph['object_path']
        entry = calls[0]['arguments'][0]['value']
        assert entry in by_offset
        function['ubergraph_entry_vm_offset'] = entry
        branch_calls = []
        for offset, instruction in by_offset.items():
            if offset < entry:
                continue
            if instruction['op'] in ('EX_Jump', 'EX_Return'):
                break
            if instruction['op'] == 'EX_Context':
                branch_calls.append(instruction['expression'])
        function['ubergraph_entry_calls'] = branch_calls
    return functions


def audit_s4_sources(package, after, sector_blueprint, broken_process):
    by_path = {export['object_path']: export for export in package['exports']}
    components = []
    for actor in ('Sector_S3_2', 'Base_S3_Attack_4', 'Base_S3_Defend_5'):
        owner = by_path['Cracked_Breakthrough.PersistentLevel.' + actor]
        for field, reference in owner['values'].items():
            if not field.endswith('SplineAreaComponent'):
                continue
            component = by_path[reference]
            points = component['values'].get('SplineCurves', {}).get('Position', {}).get('Points', [])
            components.append({
                'actor': owner['object_path'], 'reference_field': field,
                'component_path': reference,
                'serialized_property_names': list(component['values']),
                'instance_spline_point_count': len(points),
                'local_xyz_cm': [point['OutVal'] for point in points],
                'interpolation_modes': sorted({point['InterpMode'] for point in points}),
            })
    extra = next(c for c in components if c['reference_field'] == 'ExtraSectorSplineAreaComponent')
    template = next(e for e in sector_blueprint['exports']
                    if e['object_path'] == 'Default__BP_BattleSector_C.ExtraSectorSplineAreaComponent')
    template_points = template['values']['SplineCurves']['Position']['Points']
    assert extra['local_xyz_cm'] == [point['OutVal'] for point in template_points]
    assert len(extra['local_xyz_cm']) == 3
    local = np.array(extra['local_xyz_cm'])
    extra.update(
        matches_blueprint_default_control_positions=True,
        default_component_path=template['object_path'],
        default_interpolation_modes=sorted({point['InterpMode'] for point in template_points}),
        local_axis_extent_m=((local.max(axis=0) - local.min(axis=0)) / 100).tolist(),
    )
    level_contents = []
    for level in (after, broken_process):
        assert not level['failures'] and not level['unknown_fields']
        gameplay_objects = [e['object_path'] for e in level['exports']
                            if any(name in e['class'] for name in
                                   ('BattleSector', 'BattleCampSector', 'SpawnArea', 'SplineAreaComponent'))]
        assert not gameplay_objects
        level_contents.append({
            'source_path': level['source']['path'], 'export_count': len(level['exports']),
            'exports': [{'object_path': e['object_path'], 'class': e['class']} for e in level['exports']],
            'sector_camp_anchor_spawn_or_spline_exports': gameplay_objects,
        })
    manifest = json.loads((ROOT / 'extraction-manifest.json').read_text('utf-8'))
    decode_report = json.loads((ROOT / 'package-decode-report.json').read_text('utf-8'))
    lua_reports = [item for item in decode_report if item['path'].endswith('.lua')]
    assert all(item['returncode'] == 0 for item in lua_reports)
    lua_evidence = []
    for filename, needles in (
        ('BreakthroughRedeploySectorAnchorPointView.lua', (
            'gameState.OnRspSectorAnchorOwnerCampChanged:Add(',
            'function BreakthroughRedeploySectorAnchorPointView:OnRspSectorAnchorOwnerCampChanged(',
            'self:CanBeClicked()',
        )),
        ('BreakthroughSplineAreaView.lua', ('self:SetSplineAreaWidget(splineAreaWidget)',)),
    ):
        report = next(item for item in lua_reports if item['path'].endswith('/' + filename))
        entry = next(item for item in manifest.values() if item['path'] == report['path'])
        assert entry['source_platform'] == 'PC installation'
        assert hashlib.sha256((ROOT / entry['file']).read_bytes()).hexdigest() == report['sha256'] == entry['sha256']
        decoded = ROOT / report['output']
        text = decoded.read_text('utf-8')
        assert all(needle in text for needle in needles)
        lua_evidence.append({
            'pak': entry['pak'], 'source_path': entry['path'], 'source_sha256': entry['sha256'],
            'decompiled_file': report['output'],
            'decompiled_sha256': hashlib.sha256(decoded.read_bytes()).hexdigest(),
            'matching_lines': [{'line': number, 'text': line.strip()}
                               for number, line in enumerate(text.splitlines(), 1)
                               if any(needle in line for needle in needles)],
        })
    return {
        'scope': 'serialized_PC_C_sector_components_post_event_sublevels_and_UI_Lua',
        'sector': by_path['Cracked_Breakthrough.PersistentLevel.Sector_S3_2'],
        'boundary_components': components, 'post_event_sublevel_contents': level_contents,
        'successful_PC_lua_decompilations': len(lua_reports), 'UI_Lua_evidence': lua_evidence,
        'post_event_activity_boundary_verified': False,
        'post_event_respawn_eligibility_native_body_verified': False,
    }


def build_levelution_audit(package, damage_table, damage_row, registry_row):
    source = ROOT / package['source']['file']
    header, payload = source.read_bytes(), source.with_suffix('.uexp').read_bytes()
    assert hashlib.sha256(header).hexdigest() == package['header_sha256']
    assert hashlib.sha256(payload).hexdigest() == package['payload_sha256']
    raw_package, fname, resolve = analyze_pc_commander.package_reader(header)
    by_path = {export['object_path']: index for index, export in enumerate(package['exports'], 1)}
    for export in raw_package['exports']:
        start = export['serial_offset'] - len(header)
        export['properties'], _ = read_properties(payload, start, start + export['serial_size'], fname, resolve)

    def index(reference):
        if ':' in reference:
            asset, suffix = reference.split(':', 1)
            reference = asset.rsplit('.', 1)[-1] + '.' + suffix
        return by_path[reference]

    def record(reference):
        number = index(reference)
        export = package['exports'][number - 1]
        return {'export_index': number, 'object_path': export['object_path'],
                'class': export['class'], 'values': export['values']}

    trigger = record('Cracked_Breakthrough.PersistentLevel.DamageEventTriggerVolume_1')
    values = trigger['values']
    anchor = record(values['CoorAnchor'])
    assert anchor['values']['NameInIcon'] == 'C1'
    assert values['NeedUnloadSubWorlds'] == ['Cracked_Warehouse']
    assert values['NeedLoadLevel'].endswith('/Cracked_AfterLevelution_HD')
    assert values['CoorSequencePath'].endswith('/Cracked_Levelution_HD.Cracked_Levelution_HD')
    assert damage_row['row_name'] == 'Cracked_BigEvent_Commander' and damage_row['MapId'] == 602
    assert registry_row['DefaultPath'] == '/Game/DataTables/Breakthrough/DamageEventTable.DamageEventTable'
    sectors = [e for e in package['exports'] if e['class'].endswith('BP_BattleSector_C')
               and anchor['export_index'] in [index(ref) for ref in e['values'].get('SectorAnchors', [])]]
    assert len(sectors) == 1 and sectors[0]['values']['SectorID'] == '10022'

    def polygon(owner, field):
        component_path = owner['values'][field]
        component_index = index(component_path)
        component = package['exports'][component_index - 1]['values']
        points = component['SplineCurves']['Position']['Points']
        modes = sorted({point['InterpMode'] for point in points})
        assert modes == ['CIM_Linear']
        matrix = component_matrix(raw_package, component_index)
        local = np.asarray([point['OutVal'] for point in points], dtype=float)
        transformed = local @ matrix[:3, :3].T + matrix[:3, 3]
        world, difference = transformed, None
        if 'WorldSplinePoint' in component:
            world = np.asarray(component['WorldSplinePoint'], dtype=float)
            assert world.shape == transformed.shape
            difference = float(np.abs(world - transformed).max())
            assert difference < 0.05
        return {'component_path': component_path, 'component_export_index': component_index,
                'reference_field': field, 'point_count': len(world),
                'world_xyz_ue_cm': world.tolist(), 'world_xyz_m': (world / 100).tolist(),
                'interpolation_modes': modes, 'explicit_closed_loop': component.get('bClosedLoop'),
                'coordinate_source': 'WorldSplinePoint' if difference is not None else 'spline_plus_component_transform',
                'cached_transform_max_difference_cm': difference}

    areas, features = [], []
    groups = ('Camp0InnerSpawnAreas', 'Camp0OuterSpawnAreas', 'Camp1InnerSpawnAreas',
              'Camp1OuterSpawnAreas', 'GuaranteedRebornAreas')
    for group in groups:
        for reference in anchor['values'][group]:
            area = record(reference)
            root_matrix = component_matrix(raw_package, index(area['values']['RootComponent']))
            area.update(anchor_reference_field=group, actor_origin_ue_cm=root_matrix[:3, 3].tolist(),
                        geometry=polygon(area, 'SectorSplineAreaComponent'),
                        post_event_activation_verified=False)
            areas.append(area)
    assert [len(anchor['values'][group]) for group in groups] == [7, 7, 7, 7, 2]
    reborn_area = polygon(anchor, 'SectorRebornSplineAreaComponent')
    for area in areas + [{'object_path': anchor['object_path'], 'anchor_reference_field': 'SectorRebornSplineAreaComponent',
                          'geometry': reborn_area}]:
        geometry = area['geometry']
        xy = [point[:2] for point in geometry['world_xyz_m']]
        if xy[0] != xy[-1]:
            xy.append(xy[0])
        features.append({'type': 'Feature', 'properties': {
            'anchor': 'C1', 'map_id': 602, 'associated_sector_id': '10022',
            'actor': area['object_path'], 'reference_field': area['anchor_reference_field'],
            'component_path': geometry['component_path'], 'source_point_count': geometry['point_count'],
            'commander_mode_binding_verified': True,
            'post_event_activation_verified': False,
            'geometry_scope': 'serialized_C1_respawn_area_candidates',
        }, 'geometry': {'type': 'Polygon', 'coordinates': [xy]}})

    after = json.loads((ROOT / 'decoded-packages/Cracked_AfterLevelution_HD.json').read_text('utf-8'))
    sequence = json.loads((ROOT / 'decoded-packages/Cracked_Levelution_HD.json').read_text('utf-8'))
    sector_blueprint = json.loads((ROOT / 'decoded-packages/BP_BattleSector.json').read_text('utf-8'))
    broken_process = json.loads((ROOT / 'decoded-packages/Cracked_Levelution_Forbrokenprocess.json').read_text('utf-8'))
    assert after['source']['path'].endswith(values['NeedLoadLevel'].removeprefix('/Game') + '.umap')
    assert sequence['source']['path'].endswith(values['CoorSequencePath'].split('.')[0].removeprefix('/Game') + '.uasset')
    assert not after['failures'] and not after['unknown_fields']
    sequence_functions = decode_sequence_functions(sequence)
    native_index = json.loads((OUTPUT / 'native-levelution/profile-function-index.json').read_text('utf-8'))
    labels = json.loads((ROOT / 'native-levelution-symbols.json').read_text('utf-8'))
    executable = Path(native_index['exe']).read_bytes()
    assert hashlib.sha256(executable).hexdigest() == native_index['exe_sha256']
    for label in labels:
        text = label['text'].encode('ascii')
        assert executable[label['offset']:label['offset'] + len(text)] == text
    source_assets = {}
    for name, item in [('main_level', package), ('damage_table', damage_table),
                       ('after_levelution_hd', after), ('sequence_hd', sequence),
                       ('sector_blueprint', sector_blueprint), ('broken_process_level', broken_process)]:
        origin = item.get('source', item)
        if 'file' in origin:
            asset = ROOT / origin['file']
            assert hashlib.sha256(asset.read_bytes()).hexdigest() == item['header_sha256']
            assert hashlib.sha256(asset.with_suffix('.uexp').read_bytes()).hexdigest() == item['payload_sha256']
        source_assets[name] = {
            'pak': origin['pak'], 'path': origin['path'],
            'header_sha256': item['header_sha256'], 'payload_sha256': item['payload_sha256'],
        }
    trigger_tags = raw_package['exports'][trigger['export_index'] - 1]['properties']
    raw_fields = [tag for tag in trigger_tags if tag['name'] in
                  ('EventTriggerTimes', 'EventDelayTime', 'EventDuration', 'IsAfterBigEventForceRebornOuter',
                   'CoorAnchor', 'NeedUnloadSubWorlds', 'NeedLoadLevel', 'CoorSequencePath')]
    result = {
        'summary': {
            'source_platform': 'PC installation WindowsClient.pak', 'map_id': 602,
            'resource_version': '1.101.37119.18.19', 'commander_mode_binding_verified': True,
            'phase_label': 'S4', 'phase_label_source': 'user_definition_of_post_C1_destruction_phase',
            'serialized_sector_id_containing_C1': '10022',
            'C1_destruction_resource_bindings_verified': True,
            'C1_attack_respawn_observed_by': 'user',
            'post_event_ownership_setter_verified': False,
            'post_event_respawn_selection_verified': False,
            'post_event_activity_boundary_verified': False,
            'live_server_or_match_verified': False,
        },
        'commander_damage_table_row': damage_row, 'damage_table_registry_row': registry_row,
        'trigger': trigger, 'trigger_field_serialization': raw_fields,
        'damage_volume': record(values['DamageVolume']), 'C1_anchor': anchor,
        'respawn_area_counts': {group: len(anchor['values'][group]) for group in groups},
        'respawn_areas': areas, 'anchor_reborn_geometry': reborn_area,
        'sequence_functions': sequence_functions,
        'S4_source_checks': audit_s4_sources(package, after, sector_blueprint, broken_process),
        'sequence_decode_scope': {'tagged_property_failures': sequence['failures'],
                                  'unknown_fields': sequence['unknown_fields'],
                                  'five_blueprint_function_bytecodes_verified': True,
                                  'full_timeline_binding_verified': False},
        'after_levelution_reset_delegates': [
            {'object_path': e['object_path'], 'OnLevelReset': e['values']['OnLevelReset']}
            for e in after['exports'] if 'OnLevelReset' in e['values']],
        'native_implementation': {
            'exe': native_index['exe'], 'exe_sha256': native_index['exe_sha256'],
            'labels': labels, 'label_bytes_rechecked': True,
            'native_function_bodies_recovered': False,
            'static_disassembly_status': 'unvalidated_instruction_stream',
        },
        'source_assets': source_assets,
        'remaining_uncertainties': [
            'The native meaning of integer IsAfterBigEvent* fields and the C1 ownership assignment have not been recovered.',
            'C1 attacker respawn after destruction is user-reported. The saved candidate areas and event configuration are verified, while their runtime selection remains unverified.',
            'The table stores EventTriggerTimes=1200 and LegalAttackerValueIds[2000001]=600. The damage-contribution accumulation code remains unverified.',
            'The post-event activity borders and vehicle behavior cannot be resolved from the baseline sector counts alone.',
            'Five sequence Blueprint function bytecodes are decoded. The cooked evaluation template and sequence binding data remain partially decoded.',
        ],
    }
    geojson = {'type': 'FeatureCollection', 'name': 'PC commander C1 serialized respawn area candidates',
               'coordinate_system': {'type': 'local_cartesian', 'units': 'meters',
                                     'axis': 'Unreal world X/Y', 'geographic': False},
               'features': features}
    write_json(OUTPUT / 'pc-ember-commander-c1-event.json', result)
    write_json(OUTPUT / 'pc-ember-commander-c1-respawn-candidates.geojson', geojson)
    return result
