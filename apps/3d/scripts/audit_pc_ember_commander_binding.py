"""Join verified PC commander tables to the named Cracked level and geometry."""
import copy
import csv
import gzip
import hashlib
import json
from pathlib import Path

from recover_pc_commander_config import write_json
from audit_pc_ember_levelution import build_levelution_audit

WORKSPACE = Path(__file__).resolve().parents[1]
PC_ROOT = WORKSPACE / 'resources/pc-1.101.37119.18'
NAMED = PC_ROOT / 'named-commander-resources'
OUTPUT = PC_ROOT / 'ember-commander-audit'
INSTALLATION = Path('D:/Delta Force/Delta Force')


def main():
    tables = json.loads((NAMED / 'decoded-tables.json').read_text('utf-8'))
    manifest = json.loads((NAMED / 'extraction-manifest.json').read_text('utf-8'))
    audit = json.loads((NAMED / 'index-audit-summary.json').read_text('utf-8'))
    shared = json.loads((OUTPUT / 'pc-ember-shared-gameplay.json').read_text('utf-8'))
    package = json.loads((NAMED / 'decoded-packages/Cracked_Breakthrough.json').read_text('utf-8'))
    assert len(audit['paks']) == 232 and not audit['failures']
    assert all(t.get('end_verified') and not t.get('unknown_fields') and 'error' not in t for t in tables)
    assert not package['failures'] and not package['unknown_fields']
    assert package['header_sha256'] == shared['source']['header_sha256']
    assert package['payload_sha256'] == shared['source']['exports_sha256']
    for entry in manifest.values():
        assert entry['source_platform'] == 'PC installation'
        assert hashlib.sha256((NAMED / entry['file']).read_bytes()).hexdigest() == entry['sha256']
        assert any(entry[k] for k in ('stored_sha1_matches', 'decrypted_packed_sha1_matches', 'unpacked_sha1_matches'))

    by_name = {}
    for table in tables:
        name = Path(table['path']).stem
        assert name not in by_name, ('Ambiguous table', name)
        by_name[name] = table

    def row(name, field, value):
        selected = [r for r in by_name[name]['rows'] if r[field] == value]
        assert len(selected) == 1, (name, field, value, len(selected))
        return selected[0]

    map_config = row('MapConfig', 'MapID', 602)
    reborn = row('BreakthroughRebornConfigTable', 'MapID', 602)
    mode = row('BreakthroughTableExtra', 'MapID', 602)
    match = row('MatchModeDataConfig', 'MapID', 602)
    vehicles = row('BreakthroughVehicleSpawnerTable', 'MapID', 602)
    sector_extra = row('BattleSectorTableExtra', 'MapID', 602)
    balance = row('BreakthroughIngameBalanceTable', 'MapID', 602)
    base = row('BreakthroughTable', 'MapID', 110102)
    airdrop = row('BreakthroughAirDropVehicleLimitTable', 'MapID', 602)
    damage_event = row('DamageEventTable', 'MapId', 602)
    damage_registry = row('DataTableAssetInfo', 'row_name', 'DamageEventTable')
    assert map_config['LevelFullPath'] == '/Game/Maps/Cracked_Breakthrough/Cracked_Breakthrough'
    assert reborn['InGameMapID'] == '110102'
    assert mode['SubGameMode'] == 'EDFMGamePlaySubMode::GamePlaySubMode_Commander'
    assert vehicles['row_name'] == '指挥官烬区攻防' and vehicles['DynamicLayoutId'] == -1
    assert match['MatchModeID'] == 213602704 and match['MatchSubMode'] == 70
    assert damage_event['row_name'] == 'Cracked_BigEvent_Commander'
    world_settings = shared['world_settings'][0]['properties']
    assert world_settings['GameMapID_HD'] == reborn['InGameMapID']
    config_root = NAMED / 'recovered-assets/pak-0-0-pakchunk1-WindowsClient.pak/DeltaForce/Config'
    assert 'bIsHD=True' in (config_root / 'Windows/WindowsEngine.ini').read_text('utf-8-sig')
    assert '+RedirectedPackagePathsForR13N=/Game/DataTables/' in (config_root / 'DefaultEngine.ini').read_text('utf-8-sig')

    # Audit every installed directory for alternate copies of the selected table names.
    coverage = {name: [] for name in by_name}
    named_level_copies = []
    for pak in audit['paks']:
        path = INSTALLATION / pak['pak']
        assert path.stat().st_size == pak['pak_bytes']
        assert path.stat().st_mtime_ns == pak['source_mtime_ns']
        with gzip.open(NAMED / pak['index_file'], 'rt', encoding='utf-8') as handle:
            index = json.load(handle)
        assert index['primary_sha1_verified'] and index['directory_sha1_verified']
        for item in index['matches']:
            name = Path(item['path']).stem
            if item['path'].endswith('.uasset') and '/DataTables/' in item['path'] and name in coverage:
                coverage[name].append({'pak': index['pak'], 'path': item['path']})
            if item['path'].endswith('/Cracked_Breakthrough/Cracked_Breakthrough.umap'):
                named_level_copies.append({'pak': index['pak'], 'path': item['path']})
    assert all(len(copies) == 1 for copies in coverage.values())
    assert len(named_level_copies) == 1
    combinations = [t for name, t in by_name.items() if name.endswith('_CombinationTable')]
    assert all(t['row_count'] == 0 for t in combinations)

    stages = copy.deepcopy(shared['stages'])
    stage_ids = [int(s['sector_id']) for s in stages]
    assert stage_ids == [v['key'] for v in sector_extra['BattleSectorExtraDataMap']]
    assert stage_ids == [v['key'] for v in balance['BreakthroughBalanceDataMap']]
    assert stage_ids == [10020, 10021, 10022]
    for stage, extra in zip(stages, sector_extra['BattleSectorExtraDataMap']):
        generic = row('BattleSectorTable', 'row_name', stage['sector_id'])
        assert generic['SerialNumber'] == extra['value']['SerialNumber']
        stage['pc_base_config'] = generic
        stage['commander_override_config'] = extra['value']
        stage['commander_mode_binding_verified'] = True
        stage['record_scope'] = 'serialized_BattleSector_with_event_dependent_runtime_state'

    levelution = build_levelution_audit(package, by_name['DamageEventTable'], damage_event, damage_registry)
    phases = [
        {'phase': 1, 'label': 'A', 'associated_sector_id': '10020', 'state': 'sector_A'},
        {'phase': 2, 'label': 'B', 'associated_sector_id': '10021', 'state': 'sector_B'},
        {'phase': 3, 'label': 'C1 爆破前', 'associated_sector_id': '10022', 'state': 'before_C1_destruction'},
        {'phase': 4, 'label': 'C1 爆破后', 'associated_sector_id': '10022', 'state': 'after_C1_destruction',
         'label_source': 'user_definition_of_fourth_phase',
         'event_configuration_verified': True,
         'C1_attacker_respawn_behavior_source': 'user_observation',
         'post_event_ownership_and_respawn_runtime_verified': False},
    ]

    regions = copy.deepcopy(shared['regions'])
    for region in regions:
        region['commander_mode_binding_verified'] = True
        region['binding_scope'] = 'installed_PC_MapID_602_configuration'
        region['event_state_scope'] = 'serialized_baseline_level_geometry'
        region['post_destruction_runtime_state_verified'] = False
    geojson = json.loads((OUTPUT / 'pc-ember-regions-local-meters.geojson').read_text('utf-8'))
    for feature in geojson['features']:
        feature['properties']['commander_mode_binding_verified'] = True
        feature['properties']['binding_scope'] = 'installed_PC_MapID_602_configuration'
        feature['properties']['event_state_scope'] = 'serialized_baseline_level_geometry'
        feature['properties']['post_destruction_runtime_state_verified'] = False
    geojson['name'] = 'PC commander Cracked MapID 602, local UE XY meters'
    geojson['coordinate_system'] = {'type': 'local_cartesian', 'units': 'meters',
                                  'axis': 'Unreal world X/Y', 'geographic': False}
    assert len(regions) == len(geojson['features']) == 14
    assert sum(r['point_count'] for r in regions) == 349
    for region, feature in zip(regions, geojson['features']):
        expected = [p[:2] for p in region['world_xyz_m']]
        if expected[-1] != expected[0]:
            expected.append(expected[0])
        assert feature['geometry']['coordinates'][0] == expected

    templates = {r['Template']: r for r in by_name['VehicleSpawnerCommonInfoOfTemplateTable']['rows']}
    vehicle_types = {r['VehicleId']: r for r in by_name['VehicleDataTable']['rows']}
    branches = [
        ('standard', 'StandardTemplate', 'StandardSpawnerSectorData', 'BP_VehicleSpawner_Breakthrough_C'),
        ('activity', 'ActivityTemplate', 'ActivitySpawnerSectorData', None),
        ('camp', 'CampTemplate', 'CampSpawnerDataSectorData', 'BP_CampVehicleSpawner_Breakthrough_C'),
    ]
    rules, bound_actors = [], set()
    for branch, template_field, sectors_field, actor_class in branches:
        for stage_index, sector in enumerate(vehicles[sectors_field]):
            for camp in sector['SpawnersOfCamp']:
                for vehicle in camp['value']['SpawnersOfVehicle']:
                    data = vehicle['value']
                    for spawner in data['SpawnersData']:
                        actors = [a for a in shared['vehicle_spawners']
                                  if a['spawner_id'] == spawner['SpawnerID'] and a['class'].endswith(actor_class)]
                        assert len(actors) == 1, (branch, spawner['SpawnerID'])
                        actor = actors[0]
                        assert not spawner['bIsUseSelfGovernedInfo']
                        template = templates[vehicles[template_field]]
                        common = [v['value'] for v in template['CommonInfoOfVehicles'] if v['key'] == vehicle['key']]
                        assert len(common) == 1
                        resolved_vehicle = vehicle_types[vehicle['key']]
                        bound_actors.add(actor['actor'])
                        rules.append({
                            'branch': branch, 'stage_array_index': stage_index,
                            'sector_id': stage_ids[stage_index], 'stage_label': stages[stage_index]['label'],
                            'camp': camp['key'], 'vehicle_id': vehicle['key'],
                            'vehicle_display_name': resolved_vehicle['GMDisplayName'],
                            'vehicle_class': resolved_vehicle['VehicleClass'],
                            'spawner_table_vehicle_name': data['VehicleName'],
                            'template_vehicle_name': common[0]['VehicleName'],
                            'spawner_id': spawner['SpawnerID'], 'actor': actor['actor'],
                            'actor_class': actor['class'], 'world_xyz_ue_cm': actor['world_xyz_ue_cm'],
                            'world_xyz_m': [v / 100 for v in actor['world_xyz_ue_cm']],
                            'serialized_actor_camp': actor['properties'].get('OwnerCamp'),
                            'template_id': vehicles[template_field], 'template_row': template['row_name'],
                            'template_values': common[0],
                            'single_use': data['bIsSingleUse'],
                            'max_number_for_single_use': data['MaxNumberForSingleUse'],
                            'condition_map': spawner['SpawnerActiveConditionInfoMap'],
                            'dynamically_balanced_vehicle': spawner['bIsDynamicallyBalancedVehicle'],
                            'self_governed_info_enabled': spawner['bIsUseSelfGovernedInfo'],
                            'source_table_row': vehicles['row_name'],
                            'commander_mode_binding_verified': True,
                            'runtime_spawn_count_and_reset_verified': False,
                            'post_destruction_vehicle_activation_verified': False,
                        })
    assert len(rules) == 13 and len(bound_actors) == 7
    standard = [r for r in rules if r['branch'] == 'standard']
    assert len(standard) == 4
    assert all(len(vehicles[f]) == 3 for f in ('StandardSpawnerSectorData', 'CampSpawnerDataSectorData'))
    assert not vehicles['ActivitySpawnerSectorData']
    links = copy.deepcopy(shared['deployment_links'])
    for link in links:
        matching = [r for r in standard if r['actor'] == link['spawner_actor'] and
                    str(r['sector_id']) == link['stage'] and r['camp'] == link['owner_camp']]
        assert len(matching) == 1
        link['commander_mode_binding_verified'] = True
        link['vehicle_id'] = matching[0]['vehicle_id']
    unreferenced = [a for a in shared['vehicle_spawners'] if a['actor'] not in bound_actors]

    state = json.loads((NAMED / 'decoded-packages/BP_GameState_Breakthrough.json').read_text('utf-8'))
    commander_component = [e for e in state['exports']
                           if e['class'] == '/Script/Breakthrough.BattleFieldCommanderDataComponent']
    assert len(commander_component) == 1
    approvals = {k: commander_component[0]['values'][k] for k in
                 ('VehicleDeployApprovalDuration', 'VehicleDeployApprovalRejectCoolDown')}
    source_tables = {name: {k: table[k] for k in
                           ('pak', 'path', 'header_sha256', 'payload_sha256', 'row_count', 'end_verified')}
                     for name, table in by_name.items()}
    version_file = INSTALLATION / 'DeltaForce/Config/UserGameVersion.ini'
    version_text = version_file.read_text('utf-8-sig')
    assert 'GameResVersionStr=1.101.37119.18.19' in version_text
    result = {
        'summary': {
            'installation': str(INSTALLATION), 'resource_version': '1.101.37119.18.19',
            'map_id': 602, 'pc_ingame_map_id': 110102, 'match_mode_id': match['MatchModeID'],
            'submode': mode['SubGameMode'], 'mode_binding_verified': True,
            'verification_scope': 'local_installed_PC_configuration_and_serialized_level',
            'live_server_or_match_verified': False,
            'serialized_sector_count': 3, 'gameplay_phase_count': len(phases),
            'gameplay_phase_count_basis': 'user_phase_definition_and_verified_C1_event_resources',
            'objectives': 5, 'regions': 14, 'source_region_vertices': 349,
            'region_state_scope': 'serialized_baseline_level_geometry',
            'C1_destruction_configuration_verified': True,
            'post_destruction_ownership_and_respawn_runtime_verified': False,
            'configured_spawner_actor_count': 7, 'standard_spawner_actor_count': 4,
            'camp_spawner_actor_count': 3, 'stage_spawner_references': len(rules),
            'source_platform': 'PC installation WindowsClient.pak',
        },
        'binding': {
            'map_config': map_config, 'match_mode_config': match,
            'reborn_config': {k: reborn[k] for k in ('row_name', 'MapID', 'InGameMapID')},
            'world_settings': world_settings,
            'breakthrough_extra': mode,
            'damage_event_row': damage_event,
            'vehicle_row_identity': {k: vehicles[k] for k in
                                     ('row_name', 'MapID', 'DynamicLayoutId', 'StandardTemplate', 'ActivityTemplate', 'CampTemplate')},
            'r13n_redirect_config': 'DeltaForce/Config/DefaultEngine.ini:276',
            'pc_hd_config': 'DeltaForce/Config/Windows/WindowsEngine.ini:744',
            'named_level': named_level_copies[0],
        },
        'stage_record_scope': 'serialized_BattleSector_records',
        'stages': stages, 'gameplay_phases': phases,
        'c1_destruction_event': {
            'summary': levelution['summary'],
            'table_row': damage_event,
            'trigger_object': levelution['trigger']['object_path'],
            'respawn_area_counts': levelution['respawn_area_counts'],
            'evidence_file': 'pc-ember-commander-c1-event.json',
            'respawn_candidates_file': 'pc-ember-commander-c1-respawn-candidates.geojson',
        },
        'objectives': shared['objectives'], 'regions': regions,
        'deployment_hubs': shared['deployment_hubs'], 'deployment_links': links,
        'vehicle_rules': rules, 'level_spawners_absent_from_commander_row': unreferenced,
        'base_player_cooldown_fields': {k: base[k] for k in
                                       ('AttackerPlayerVehicleRefreshCD', 'DefenderPlayerVehicleRefreshCD')},
        'airdrop_limit_row': airdrop,
        'commander_approval_component_defaults': approvals,
        'commander_deploy_lock_rows': by_name['CommanderVehicleDeployLockTable']['rows'],
        'remaining_uncertainties': [
            'The fourth phase uses the user-defined post-C1-destruction state. Native C1 ownership assignment, respawn selection, and post-event activity borders remain unverified.',
            'VehicleCD/SelfVehicleCD and the base player cooldown fields are verified as separate serialized values. Their final runtime assignments and reset timing remain untraced.',
            'MaxNumberForSingleUse is a saved single-use limit. Whole-match totals and resets across stage changes, camp swaps, and rounds remain unverified.',
            'The camp branch repeats its three entries in all three stage arrays. The semantics of condition-map keys 0/1 and the dynamic-balance activation gate remain unverified.',
            'The global commander lock table stores MapID=0 and SectorID/Camp=-1. The native wildcard matching and approval state machine remain untraced.',
            'Coordinates identify serialized spawner actor origins. Native spawn adjustment and any server-side overrides have not been observed in a running match.',
        ],
        'source_tables': source_tables,
        'level_header_sha256': package['header_sha256'],
        'level_payload_sha256': package['payload_sha256'],
        'version_file_sha256': hashlib.sha256(version_file.read_bytes()).hexdigest(),
    }
    write_json(OUTPUT / 'pc-ember-commander.json', result)
    write_json(OUTPUT / 'pc-ember-commander-regions-local-meters.geojson', geojson)
    with (OUTPUT / 'pc-ember-commander-vehicle-rules.csv').open('w', encoding='utf-8-sig', newline='') as handle:
        writer = csv.writer(handle)
        writer.writerow(['Branch', 'StageArrayIndex', 'SectorID', 'Stage', 'Camp', 'VehicleID',
                         'VehicleNameFromVehicleDataTable', 'SpawnerID', 'Actor', 'X_UE_cm', 'Y_UE_cm', 'Z_UE_cm',
                         'TemplateRow', 'VehicleCD', 'SelfVehicleCD', 'SingleUse', 'MaxNumberForSingleUse',
                         'DynamicallyBalancedVehicle', 'ConditionMapJSON', 'CommanderBindingVerified'])
        for rule in rules:
            writer.writerow([rule['branch'], rule['stage_array_index'], rule['sector_id'], rule['stage_label'],
                             rule['camp'], rule['vehicle_id'], rule['vehicle_display_name'], rule['spawner_id'],
                             rule['actor'], *rule['world_xyz_ue_cm'], rule['template_row'],
                             rule['template_values']['VehicleCD'], rule['template_values']['SelfVehicleCD'],
                             rule['single_use'], rule['max_number_for_single_use'], rule['dynamically_balanced_vehicle'],
                             json.dumps(rule['condition_map'], ensure_ascii=False), True])
    validation = {
        'source_root': str(INSTALLATION), 'verified_pc_paks': len(audit['paks']),
        'indexed_file_entries': sum(p['file_count'] for p in audit['paks']),
        'extracted_files': len(manifest), 'extracted_bytes': sum(e['bytes'] for e in manifest.values()),
        'all_extracted_sha256_rechecked': True, 'all_extracted_record_sha1_verified': True,
        'decoded_tables': len(tables), 'all_table_serialization_ends_verified': True,
        'unknown_table_fields': 0, 'table_path_copies': coverage,
        'combination_table_rows': {Path(t['path']).stem: t['row_count'] for t in combinations},
        'named_map_matches_previous_pc_geometry_hashes': True,
        'mode_map_sector_spawner_template_vehicle_joins_verified': True,
        'explicit_hub_spawner_links_verified': len(links),
        'spawner_join_uses_both_id_and_class': True,
        'regions': len(regions), 'source_vertices': sum(r['point_count'] for r in regions),
        'local_meter_geojson_roundtrip_verified': True,
        'C1_commander_damage_table_binding_verified': True,
        'C1_trigger_anchor_HD_scene_and_sequence_references_verified': True,
        'C1_respawn_area_actor_references_verified': len(levelution['respawn_areas']),
        'C1_respawn_polygon_count': len(levelution['respawn_areas']) + 1,
        'levelution_blueprint_function_bytecodes_verified': len(levelution['sequence_functions']),
        'serialized_sector_count': len(stages), 'gameplay_phase_count': len(phases),
        'gameplay_phase_count_basis': result['summary']['gameplay_phase_count_basis'],
        'post_event_native_ownership_and_respawn_verified': False,
        'maximum_cached_vs_transformed_coordinate_difference_cm': max(
            r['cached_transform_max_difference_cm'] or 0 for r in regions),
        'runtime_verified': False,
    }
    write_json(OUTPUT / 'commander-binding-validation.json', validation)
    print(json.dumps(result['summary'], ensure_ascii=False, indent=2))
    print(json.dumps({k: validation[k] for k in
                      ('verified_pc_paks', 'indexed_file_entries', 'extracted_files', 'decoded_tables')}, ensure_ascii=False))


if __name__ == '__main__':
    main()
