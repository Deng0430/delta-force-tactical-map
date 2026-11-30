"""Export verified PC Cracked shared-level gameplay geometry without mode guesses."""
import argparse
import collections
import csv
import hashlib
import json
from pathlib import Path

import numpy as np

from inspect_cracked_detail import component_matrix
from pc_unreal_values import Values
from read_plain_unreal_packages import read_package, read_properties


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    source, output = args.source.resolve(), args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    header, data = (source / 'header.bin').read_bytes(), (source / 'exports.bin').read_bytes()
    previous = json.loads((source / 'package.json').read_text(encoding='utf-8'))['source']
    if hashlib.sha256(header).hexdigest() != previous['header_sha256'] or hashlib.sha256(data).hexdigest() != previous['exports_sha256']:
        raise ValueError('Source hashes changed')
    package, fname, resolve = read_package(header)
    if not previous['verified_export_pair'] or not data.endswith(b'\xc1\x83\x2a\x9e'):
        raise ValueError('Unverified package/export pair')
    decoder = Values(data, fname, resolve)
    decoded = {}
    by_path = {}
    for index, export in enumerate(package['exports'], 1):
        start = export['serial_offset'] - len(header)
        props, end = read_properties(data, start, start + export['serial_size'], fname, resolve)
        export['properties'] = props
        by_path[resolve(index)] = index
        decoded[index] = {p['name']: decoder.value(p) for p in props if p['name'] not in ('SplineCurves', 'TriangleList')}

    def idx(reference):
        if reference in by_path:
            return by_path[reference]
        if ':' in reference:
            asset, suffix = reference.split(':', 1)
            key = asset.rsplit('.', 1)[-1] + '.' + suffix
            return by_path[key]
        raise ValueError('Unresolved local reference: ' + reference)

    def point(index):
        root = decoded[index].get('RootComponent')
        component = idx(root) if root else index
        matrix = component_matrix(package, component)
        return matrix[:3, 3].tolist()

    regions = []
    features = []

    def region(owner, field, role, stage, label):
        reference = decoded[owner].get(field)
        if not isinstance(reference, str):
            raise ValueError('Missing region component: ' + str((owner, field)))
        component = idx(reference)
        export = package['exports'][component - 1]
        prop = next(p for p in export['properties'] if p['name'] == 'SplineCurves')
        curves = decoder.value(prop)
        points = curves['Position']['Points']
        modes = sorted({p['InterpMode'] for p in points})
        if modes != ['CIM_Linear']:
            raise ValueError('Nonlinear spline requires curve sampling: ' + str(modes))
        local = np.asarray([p['OutVal'] for p in points], dtype=float)
        matrix = component_matrix(package, component)
        transformed = local @ matrix[:3, :3].T + matrix[:3, 3]
        cached = decoded[component].get('WorldSplinePoint')
        error = None
        if isinstance(cached, list):
            world = np.asarray(cached, dtype=float)
            if world.shape != transformed.shape:
                raise ValueError('Cached spline point count differs')
            error = float(np.abs(world - transformed).max())
            if error > .05:
                raise ValueError(f'Cached/transform point disagreement: {error} cm')
        else:
            world = transformed
        result = {'stage': stage, 'kind': role, 'label': label,
                  'actor': package['exports'][owner - 1]['name'],
                  'actor_export': owner, 'component_export': component,
                  'component_path': reference, 'reference_field': field,
                  'point_count': len(world), 'interpolation_modes': modes,
                  'world_xyz_ue_cm': world.tolist(), 'world_xyz_m': (world / 100).tolist(),
                  'coordinate_source': 'serialized_WorldSplinePoint' if cached is not None else 'serialized_spline_plus_component_transform',
                  'cached_transform_max_difference_cm': error,
                  'explicit_closed_loop': decoded[component].get('bClosedLoop'),
                  'commander_mode_binding_verified': False}
        regions.append(result)
        xy = (world[:, :2] / 100).tolist()
        if xy[0] != xy[-1]:
            xy.append(xy[0])
        features.append({'type': 'Feature', 'properties': {k: v for k, v in result.items() if k not in ('world_xyz_ue_cm', 'world_xyz_m')},
                         'geometry': {'type': 'Polygon', 'coordinates': [xy]}})
        return result

    stages = []
    objectives = []
    for index, export in enumerate(package['exports'], 1):
        if not export['class'].endswith('BP_BattleSector_C'):
            continue
        props = decoded[index]
        stage = props['SectorID']
        label = props['SectorName']['text']
        stage_info = {'sector_id': stage, 'label': label, 'actor': export['name'],
                      'properties': props, 'objectives': []}
        region(index, 'SectorSplineAreaComponent', 'sector_activity', stage, label)
        for camp in props['CampSectors']:
            owner = idx(camp)
            owner_camp = decoded[owner]['OwnerCamp']
            region(owner, 'SectorSplineAreaComponent',
                   'attack_activity' if owner_camp == 0 else 'defense_activity', stage, label)
        for anchor in props['SectorAnchors']:
            owner = idx(anchor)
            objective = decoded[owner]
            objective_label = objective['NameInIcon']
            area = region(owner, 'SectorSplineAreaComponent', 'objective_capture', stage, objective_label)
            info = {'stage': stage, 'icon': objective_label, 'name': objective['Name']['text'],
                    'actor': package['exports'][owner - 1]['name'],
                    'world_xyz_ue_cm': point(idx(objective['CenterActor'])),
                    'properties': objective, 'capture_component': area['component_path']}
            objectives.append(info)
            stage_info['objectives'].append(objective_label)
        stages.append(stage_info)

    spawners = []
    hubs = []
    refresh_actors = []
    for index, export in enumerate(package['exports'], 1):
        props = decoded[index]
        if 'SpawnerID' in props:
            spawners.append({'actor': export['name'], 'actor_export': index,
                             'class': export['class'], 'spawner_id': props['SpawnerID'],
                             'world_xyz_ue_cm': point(index), 'properties': props,
                             'commander_mode_binding_verified': False})
        if export['class'].endswith('BP_SpawnAreaHub_C'):
            hubs.append({'actor': export['name'], 'actor_export': index,
                         'world_xyz_ue_cm': point(index), 'properties': props})
        if 'VehicleRefreshRule' in export['class']:
            refresh_actors.append({'actor': export['name'], 'class': export['class'], 'properties': props})
    world_settings = [{'actor': e['name'], 'properties': decoded[i]}
                      for i, e in enumerate(package['exports'], 1) if e['class'] == '/Script/DFMGameplay.DFMWorldSettings']
    deployment_links = []
    for stage in stages:
        for camp_path in stage['properties']['CampSectors']:
            camp = decoded[idx(camp_path)]
            for hub_path in camp.get('SpawnAreaHubs', []):
                hub_index = idx(hub_path)
                hub = decoded[hub_index]
                for spawner_path in hub.get('VehicleSpawners', []):
                    spawner_index = idx(spawner_path)
                    deployment_links.append({
                        'stage': stage['sector_id'], 'stage_label': stage['label'],
                        'owner_camp': camp['OwnerCamp'],
                        'hub_actor': package['exports'][hub_index - 1]['name'],
                        'hub_world_xyz_ue_cm': point(hub_index),
                        'spawner_actor': package['exports'][spawner_index - 1]['name'],
                        'spawner_id': decoded[spawner_index]['SpawnerID'],
                        'spawner_world_xyz_ue_cm': point(spawner_index),
                        'commander_mode_binding_verified': False})
    id_counts = collections.Counter(s['spawner_id'] for s in spawners)
    summary = {'source_platform': 'PC installation WindowsClient.pak',
               'source_pak': previous['pak'], 'source_header_record': previous['record'],
               'shared_level': 'Cracked_Breakthrough', 'serialized_sector_count': len(stages),
               'region_state_scope': 'serialized_baseline_level_geometry',
               'objectives': len(objectives), 'regions': len(regions),
               'region_kinds': dict(collections.Counter(r['kind'] for r in regions)),
               'spawners': len(spawners), 'deployment_hubs': len(hubs),
               'unique_spawner_ids': len(id_counts),
               'duplicate_spawner_ids': {k: v for k, v in id_counts.items() if v > 1},
               'explicit_deployment_spawner_links': len(deployment_links),
               'region_source_vertices': sum(r['point_count'] for r in regions),
               'region_geometry_verified': True, 'commander_mode_binding_verified': False,
               'pc_current_spawner_table_recovered': False,
               'vehicle_effective_cooldowns_verified': False,
               'vehicle_effective_deployment_counts_verified': False,
               'mobile_data_used_as_output': False}
    result = {'summary': summary, 'source': previous, 'world_settings': world_settings,
              'stage_record_scope': 'serialized_BattleSector_records',
              'stages': stages, 'objectives': objectives, 'regions': regions,
              'vehicle_spawners': spawners, 'deployment_hubs': hubs,
              'deployment_links': deployment_links,
              'vehicle_refresh_actors': refresh_actors}
    (output / 'pc-ember-shared-gameplay.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    (output / 'pc-ember-regions-local-meters.geojson').write_text(
        json.dumps({'type': 'FeatureCollection', 'name': 'PC Cracked shared level, UE local XY meters; not geographic longitude/latitude',
                    'features': features}, ensure_ascii=False, indent=2), encoding='utf-8')
    with (output / 'pc-ember-vehicle-spawners.csv').open('w', encoding='utf-8-sig', newline='') as handle:
        writer = csv.writer(handle)
        writer.writerow(['SpawnerID', 'Actor', 'X_UE_cm', 'Y_UE_cm', 'Z_UE_cm', 'SerializedVehicleID', 'SerializedOwnerCamp', 'CommanderBindingVerified'])
        for item in spawners:
            writer.writerow([item['spawner_id'], item['actor'], *item['world_xyz_ue_cm'],
                             item['properties'].get('VehicleID'), item['properties'].get('OwnerCamp'), False])
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
