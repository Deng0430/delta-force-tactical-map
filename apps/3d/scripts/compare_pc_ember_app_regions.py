"""Compare current map-tools PC winner defaults with verified PC commander regions."""
from pathlib import Path as _WorkspacePath
import sys as _workspace_sys
_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))
from workspace_paths import APP_2D, APP_3D, CURATED, resource_path
import difflib
import hashlib
import json
import subprocess
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.font_manager as font_manager
import matplotlib.patheffects as path_effects
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image
import shapely
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import nearest_points
from shapely.validation import explain_validity

WORKSPACE = Path(__file__).resolve().parents[1]
APP = Path(str(APP_2D))
PC = WORKSPACE / 'resources/pc-1.101.37119.18'
AUDIT = PC / 'ember-commander-audit'
OUTPUT = AUDIT / 'app-region-comparison'
REPORT = APP / 'docs/烬区胜者为王区域_PC资源对标.md'
REGION_NAMES = {'sector_activity': '据点活动区／阶段防线', 'attack_activity': '攻方活动区',
                'defense_activity': '守方活动区', 'objective_capture': '占领区'}
SECTOR_STAGES = {'10020': 'S1', '10021': 'S2', '10022': 'S3'}

NODE_SNAPSHOT = r"""
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const originalRead = fs.readFileSync
const root = process.cwd()
const files = {}
fs.readFileSync = function(filename, options) {
  const value = originalRead.call(fs, filename, options)
  const relative = path.relative(root, String(filename)).replaceAll('\\', '/')
  if (relative.startsWith('src/') || relative.startsWith('scripts/lib/')) {
    files[relative] = crypto.createHash('sha256').update(value).digest('hex')
  }
  return value
}
const { createConfigLoader } = require('./scripts/lib/load-config-module.cjs')
const load = createConfigLoader(root)
globalThis.localStorage = { getItem: () => null, setItem: () => {} }
const storage = load('src/utils/modeConfigStorage.ts')
const store = storage.loadModeConfigStore()
const profile = store.profiles.find(p => p.id === 'winner-takes-all')
const runtime = storage.buildRuntimeModeData(profile, 'pc', 'ember')
process.stdout.write(JSON.stringify({
  scope: 'current_source_builtin_PC_winner_configuration',
  saved_browser_or_electron_store_read: false,
  store_version: store.version,
  mode_id: profile.id,
  game_data_platform: 'pc',
  runtime_issues: runtime.issues,
  stages: runtime.map.stages,
  configured_zones: profile.platformMaps.pc.ember.zones,
  configured_objectives: profile.platformMaps.pc.ember.objectives,
  source_file_sha256: files,
}))
"""


def read_json(path):
    return json.loads(path.read_text('utf-8'))


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', 'utf-8')


def closed(points):
    result = np.asarray(points).tolist()
    if result[0] != result[-1]:
        result.append(result[0])
    return result


def app_region(stage, pc_region):
    kind = pc_region['kind']
    if kind == 'sector_activity':
        return stage['zone']['latlngs']
    if kind == 'attack_activity':
        return stage['attackBaseZone']
    if kind == 'defense_activity':
        return stage['defenseBaseZone']
    return next(p['capturable'] for p in stage['points'] if p['name'] == '据点' + pc_region['label'])


def geometry_comparison(app_xy_m, pc_xy_m):
    app_line, pc_line = LineString(closed(app_xy_m)), LineString(closed(pc_xy_m))
    app_polygon, pc_polygon = Polygon(app_xy_m), Polygon(pc_xy_m)
    pointwise = None
    if app_xy_m.shape == pc_xy_m.shape:
        pointwise = float(np.linalg.norm(app_xy_m - pc_xy_m, axis=1).max())
    sampled = shapely.hausdorff_distance(
        shapely.segmentize(app_line, 0.25), shapely.segmentize(pc_line, 0.25))
    return {
        'pointwise_max_distance_m': pointwise,
        'within_1mm_pointwise': pointwise is not None and pointwise < 0.001,
        'sampled_symmetric_boundary_distance_m': float(sampled),
        'boundary_distance_sample_spacing_m': 0.25,
        'continuous_boundary_distance_upper_error_bound_m': 0.125,
        'app_polygon_valid': bool(app_polygon.is_valid),
        'app_polygon_validity': explain_validity(app_polygon),
        'pc_polygon_valid': bool(pc_polygon.is_valid),
        'pc_polygon_validity': explain_validity(pc_polygon),
    }


def draw_basemap(axis, limits):
    xmin, xmax, ymin, ymax = limits
    tile_root = APP / 'public/maps/ember-mobile-v1'
    for x in range(int(np.floor(xmin / 16)), int(np.ceil(xmax / 16))):
        for y in range(int(np.floor(-ymax / 16)), int(np.ceil(-ymin / 16))):
            tile = tile_root / f'4_{x}_{y}.webp'
            if tile.is_file():
                with Image.open(tile) as picture:
                    axis.imshow(np.asarray(picture), extent=(x*16, (x+1)*16, -(y+1)*16, -y*16), alpha=0.6)
    axis.set(xlim=(xmin, xmax), ylim=(ymin, ymax), xlabel='工具地图 X', ylabel='工具地图 Y')
    axis.set_aspect('equal')


def draw_s1(comparison):
    font = Path('C:/Windows/Fonts/msyh.ttc')
    if font.is_file():
        font_manager.fontManager.addfont(str(font))
        plt.rcParams['font.family'] = font_manager.FontProperties(fname=str(font)).get_name()
    plt.rcParams['axes.unicode_minus'] = False
    previous = comparison['previous_shared_boundary']
    app_points = np.array(closed(previous['tool_latlng']))
    pc_points = np.array(closed(comparison['pc_tool_latlng']))
    fig, axes = plt.subplots(1, 2, figsize=(13, 7), constrained_layout=True)
    bounds = [
        (app_points[:, 1].min() - 3, app_points[:, 1].max() + 3,
         app_points[:, 0].min() - 3, app_points[:, 0].max() + 3),
        (app_points[6:14, 1].min() - 3, app_points[6:14, 1].max() + 3,
         app_points[6:14, 0].min() - 3, app_points[6:14, 0].max() + 3),
    ]
    for axis, limits, title in zip(axes, bounds, ['完整边界', '多余折返的局部范围']):
        draw_basemap(axis, limits)
        for points, color, style, width, label in [
            (pc_points, '#0072B2', '-', 2.6, '现用 PC 边界 · 35 点'),
            (app_points, '#D55E00', '--', 1.8, '更新前的共用边界 · 40 点'),
        ]:
            line, = axis.plot(points[:, 1], points[:, 0], color=color, linestyle=style,
                              linewidth=width, label=label)
            line.set_path_effects([path_effects.Stroke(linewidth=width+1.2, foreground='white'),
                                   path_effects.Normal()])
        axis.set_title(title)
        axis.legend(loc='upper right' if axis is axes[1] else 'lower right', fontsize=9, framealpha=0.95)
    extra = app_points[7:12]
    axes[1].scatter(extra[:, 1], extra[:, 0], s=25, color='#D55E00', zorder=5)
    axes[1].annotate('原数组第 8–12 点', xy=(extra[1, 1], extra[1, 0]),
                     xytext=(20, -35), textcoords='offset points', fontsize=10,
                     arrowprops={'arrowstyle': '->', 'color': '#333333'},
                     bbox={'facecolor': 'white', 'alpha': 0.9, 'edgecolor': 'none'})
    axes[1].text(0.03, 0.03, f"旧边界最大偏离约 {previous['geometry']['sampled_symmetric_boundary_distance_m']:.2f} 米\n现用 35 点边界逐点吻合 PC 轮廓",
                 transform=axes[1].transAxes, fontsize=10,
                 bbox={'facecolor': 'white', 'alpha': 0.95, 'edgecolor': '#dddddd'})
    fig.suptitle('烬区 · PC 胜者为王 · S1 据点活动区更新', fontsize=16)
    fig.supxlabel('沿用应用现有 5 据点标定及底图 · 边界距离按 UE 世界 XY 米坐标计算', fontsize=10)
    target = OUTPUT / 's1-boundary-comparison.png'
    fig.savefig(target, dpi=180, facecolor='white')
    plt.close(fig)
    return target


def draw_s4(stage, reborn_latlng, spawn_check):
    regions = [
        (stage['zone']['latlngs'], '#997300', '-', '据点活动区'),
        (stage['attackBaseZone'], '#0072B2', '-', '攻方活动区'),
        (stage['defenseBaseZone'], '#D55E00', '-', '守方活动区'),
        (stage['points'][0]['capturable'], '#009E73', '-', 'C2 占领区'),
        (reborn_latlng, '#8C3F91', '--', 'PC C1 复活范围'),
    ]
    all_points = np.concatenate([np.asarray(points) for points, *_ in regions])
    marker = spawn_check['app_marker']
    marker_latlng = np.array([marker['lat'], marker['lng']])
    link = np.array([marker_latlng, spawn_check['nearest_PC_S3_attack_boundary_tool_latlng']])
    detail_points = np.concatenate([link, reborn_latlng])
    limits = [(points[:, 1].min() - 3, points[:, 1].max() + 3,
               points[:, 0].min() - 3, points[:, 0].max() + 3)
              for points in (all_points, detail_points)]
    fig, axes = plt.subplots(1, 2, figsize=(13, 7), constrained_layout=True)
    for axis, bounds in zip(axes, limits):
        draw_basemap(axis, bounds)
        for points, color, style, label in regions:
            polygon = np.array(closed(points))
            axis.fill(polygon[:, 1], polygon[:, 0], color=color, alpha=0.07)
            axis.plot(polygon[:, 1], polygon[:, 0], color=color, linestyle=style, linewidth=2, label=label)
        axis.scatter(marker['lng'], marker['lat'], color='#222222', s=40, zorder=6)
        axis.annotate('C1大仓', (marker['lng'], marker['lat']), xytext=(8, 8),
                      textcoords='offset points', fontsize=10,
                      bbox={'facecolor': 'white', 'alpha': 0.9, 'edgecolor': 'none'})
    axes[0].set_title('S4 当前四条区域 · 沿用 PC C 阶段基础几何')
    c2 = stage['points'][0]
    axes[0].scatter(c2['lng'], c2['lat'], marker='D', color='#009E73', s=35, zorder=6)
    axes[0].annotate('C2', (c2['lng'], c2['lat']), xytext=(6, 6), textcoords='offset points')
    axes[1].set_title('C1 大仓与现用攻方活动区')
    axes[1].plot(link[:, 1], link[:, 0], color='#222222', linestyle=':', linewidth=2)
    middle = link.mean(axis=0)
    distance = spawn_check['distance_to_PC_S3_attack_polygon_m']
    axes[1].annotate(f'{distance:.2f} 米', (middle[1], middle[0]), xytext=(0, -20),
                     textcoords='offset points', ha='center',
                     bbox={'facecolor': 'white', 'alpha': 0.9, 'edgecolor': 'none'})
    handles, labels = axes[0].get_legend_handles_labels()
    fig.legend(handles, labels, loc='outside lower center', ncol=5, fontsize=9,
               title='沿用应用底图和既有标定 · 距离按 UE XY 米计算 · 爆破后运行时边界待核实',
               title_fontsize=9)
    fig.suptitle('烬区 · PC 胜者为王 · S4 区域核查', fontsize=16)
    target = OUTPUT / 's4-region-check.png'
    fig.savefig(target, dpi=180, facecolor='white')
    plt.close(fig)
    return target


def main():
    OUTPUT.mkdir(exist_ok=True)
    response = subprocess.run(['node', '-e', NODE_SNAPSHOT], cwd=APP, capture_output=True,
                              text=True, encoding='utf-8', check=True, timeout=60)
    application = json.loads(response.stdout)
    assert 'src/config/emberClientRegions.json' in application['source_file_sha256']
    assert 'src/config/emberPcWinnerS1.json' in application['source_file_sha256']
    assert 'src/utils/modeConfigStorage.ts' in application['source_file_sha256']
    assert not application['runtime_issues']
    assert [s['id'] for s in application['stages']] == ['S1', 'S2', 'S3', 'S4']
    pc_file = AUDIT / 'pc-ember-commander.json'
    pc = read_json(pc_file)
    assert pc['summary']['mode_binding_verified'] and pc['summary']['map_id'] == 602
    event = read_json(AUDIT / 'pc-ember-commander-c1-event.json')
    snapshot = read_json(APP / 'src/config/emberClientRegions.json')
    pc_snapshot = read_json(APP / 'src/config/emberPcWinnerS1.json')
    assert pc_snapshot['source']['sourceDataSha256'] == hashlib.sha256(pc_file.read_bytes()).hexdigest()
    assert pc_snapshot['source']['modeBindingVerified'] and pc_snapshot['source']['mapId'] == 602
    calibration_source = APP / snapshot['source']['sourceFile']
    source_bytes = calibration_source.read_bytes()
    assert hashlib.sha256(source_bytes).hexdigest() == snapshot['source']['sourceFileSha256']
    old_source = json.loads(source_bytes)
    matrix = np.array(old_source['calibration']['world_xy_cm_to_tool_latlng_affine'])
    inverse = np.linalg.inv(matrix[:2])

    def to_tool(world_xy_cm):
        xy = np.asarray(world_xy_cm)
        return xy @ matrix[:2] + matrix[2]

    def to_world_m(tool_latlng):
        return (np.asarray(tool_latlng) - matrix[2]) @ inverse / 100

    old_regions = {}
    for stage in old_source['stages']:
        for region in stage['activity_regions'] + [o['capture_region'] for o in stage['objectives']]:
            old_regions[region['source_component']] = region
    stages = {s['id']: s for s in application['stages']}
    comparisons = []
    for region in pc['regions']:
        stage_id = SECTOR_STAGES[region['stage']]
        app_points = app_region(stages[stage_id], region)
        previous = old_regions[region['component_path']]
        expected = previous['tool_latlng_calibrated']
        snapshot_file = 'src/config/emberClientRegions.json'
        if stage_id == 'S1' and region['kind'] == 'sector_activity':
            expected = pc_snapshot['frontline']
            snapshot_file = 'src/config/emberPcWinnerS1.json'
        assert app_points == expected
        app_xy = to_world_m(app_points)
        pc_xy = np.array(region['world_xyz_m'])[:, :2]
        comparisons.append({
            'stage': stage_id, 'kind': region['kind'], 'label': region['label'],
            'pc_component': region['component_path'],
            'app_point_count': len(app_points), 'pc_point_count': len(pc_xy),
            'app_matches_selected_region_snapshot': True,
            'selected_region_snapshot': snapshot_file,
            'app_tool_latlng': app_points,
            'pc_tool_latlng': to_tool(pc_xy * 100).tolist(),
            'app_world_xy_m': app_xy.tolist(), 'pc_world_xy_m': pc_xy.tolist(),
            'geometry': geometry_comparison(app_xy, pc_xy),
        })
    s1 = next(r for r in comparisons if r['stage'] == 'S1' and r['kind'] == 'sector_activity')
    old_vertices = [tuple(p) for p in old_regions[s1['pc_component']]['world_xyz_ue_cm']]
    pc_vertices = [tuple(p) for p in next(r for r in pc['regions'] if r['component_path'] == s1['pc_component'])['world_xyz_ue_cm']]
    edits = [operation for operation in difflib.SequenceMatcher(a=old_vertices, b=pc_vertices, autojunk=False).get_opcodes()
             if operation[0] != 'equal']
    assert edits == [('delete', 7, 12, 7, 7)]
    assert old_vertices[:7] + old_vertices[12:] == pc_vertices
    previous_points = old_regions[s1['pc_component']]['tool_latlng_calibrated']
    s1['previous_shared_boundary'] = {
        'point_count': len(previous_points), 'tool_latlng': previous_points,
        'geometry': geometry_comparison(to_world_m(previous_points), np.array(s1['pc_world_xy_m'])),
        'exact_source_vertex_edit': {'operation': 'delete', 'one_based_indices': [8, 9, 10, 11, 12],
                                    'remaining_xyz_exactly_equal_to_pc': True},
        'removed_vertices': [{'index_one_based': i+1, 'world_xyz_cm': old_vertices[i],
                              'tool_latlng': previous_points[i]} for i in range(7, 12)],
    }
    assert s1['geometry']['app_polygon_valid'] and s1['app_point_count'] == 35

    package = read_json(PC / 'named-commander-resources/decoded-packages/Cracked_Breakthrough.json')
    by_path = {e['object_path']: e['values'] for e in package['exports']}
    objectives = []
    for objective in pc['objectives']:
        stage_id = SECTOR_STAGES[objective['stage']]
        marker = next(p for p in stages[stage_id]['points'] if p['name'] == '据点' + objective['icon'])
        root = by_path[objective['properties']['RootComponent']]
        assert 'AttachParent' not in root
        actor_xyz = root['RelativeLocation']
        expected = to_tool(actor_xyz[:2])
        app_xy = to_world_m([marker['lat'], marker['lng']])
        objectives.append({'stage': stage_id, 'label': objective['icon'],
                           'app_tool_latlng': [marker['lat'], marker['lng']],
                           'pc_actor_origin_ue_cm': actor_xyz, 'pc_actor_tool_latlng': expected.tolist(),
                           'registration_residual_m': float(np.linalg.norm(app_xy - np.array(actor_xyz[:2])/100)),
                           'pc_center_actor_ue_cm': objective['world_xyz_ue_cm'],
                           'comparison_scope': 'reuse_of_existing_five_anchor_registration'})
    stage_four_regions = []
    for region in pc['regions']:
        if region['stage'] != '10022' or region['label'] == 'C1':
            continue
        points = app_region(stages['S4'], region)
        assert points == app_region(stages['S3'], region)
        stage_four_regions.append({'kind': region['kind'], 'label': region['label'],
                                   'point_count': len(points), 'equals_app_S3': True,
                                   'equals_PC_S3_within_1mm': geometry_comparison(
                                       to_world_m(points), np.array(region['world_xyz_m'])[:, :2])['within_1mm_pointwise'],
                                   'post_event_runtime_verified': False})
    assert len(stage_four_regions) == 4
    assert [point['name'] for point in stages['S4']['points']] == ['据点C2']
    c2_marker = stages['S4']['points'][0]
    c2_baseline = next(point for point in objectives if point['label'] == 'C2')
    assert [c2_marker['lat'], c2_marker['lng']] == c2_baseline['app_tool_latlng']
    s4_spawn_checks = []
    for spawn in stages['S4']['spawns']:
        kind = 'attack_activity' if spawn['side'] == 'attack' else 'defense_activity'
        region = next(region for region in pc['regions'] if region['stage'] == '10022' and region['kind'] == kind)
        polygon = Polygon(np.array(region['world_xyz_m'])[:, :2])
        point = Point(to_world_m([spawn['lat'], spawn['lng']]))
        s4_spawn_checks.append({
            'app_marker': spawn, 'PC_baseline_component': region['component_path'],
            'inside_PC_S3_same_side_activity_polygon': polygon.covers(point),
            'distance_to_PC_S3_same_side_activity_polygon_m': polygon.distance(point),
            'post_event_spawn_selection_verified': False,
        })
    c1_spawn = next(s for s in stages['S4']['spawns'] if s['name'] == 'C1大仓')
    marker_xy = to_world_m([c1_spawn['lat'], c1_spawn['lng']])
    marker_point = Point(marker_xy)
    capture = next(r for r in pc['regions'] if r['kind'] == 'objective_capture' and r['label'] == 'C1')
    c1_location = {
        'app_marker': c1_spawn, 'registered_world_xy_m': marker_xy.tolist(),
        'inside_PC_C1_capture_polygon': Polygon(np.array(capture['world_xyz_m'])[:, :2]).covers(marker_point),
        'inside_PC_C1_reborn_polygon': Polygon(np.array(event['anchor_reborn_geometry']['world_xyz_m'])[:, :2]).covers(marker_point),
        'post_event_spawn_selection_verified': False,
    }
    camp0_distances = [{
        'actor': area['object_path'], 'reference_field': area['anchor_reference_field'],
        'distance_to_polygon_m': Polygon(np.array(area['geometry']['world_xyz_m'])[:, :2]).distance(marker_point),
    } for area in event['respawn_areas'] if area['anchor_reference_field'].startswith('Camp0')]
    c1_location['nearest_Camp0_candidate'] = min(camp0_distances, key=lambda area: area['distance_to_polygon_m'])
    attack = next(region for region in pc['regions'] if region['stage'] == '10022' and region['kind'] == 'attack_activity')
    attack_polygon = Polygon(np.array(attack['world_xyz_m'])[:, :2])
    nearest = nearest_points(marker_point, attack_polygon.boundary)[1]
    c1_location.update(
        inside_PC_S3_attack_polygon=attack_polygon.covers(marker_point),
        distance_to_PC_S3_attack_polygon_m=attack_polygon.distance(marker_point),
        nearest_PC_S3_attack_boundary_tool_latlng=to_tool(np.array(nearest.coords[0]) * 100).tolist(),
    )
    matching = [r for r in comparisons if r['geometry']['within_1mm_pointwise']]
    assert len(comparisons) == 14 and len(matching) == 14
    result = {
        'summary': {'app_scope': application['scope'], 'app_mode_storage_version': application['store_version'],
                    'app_platform': 'pc', 'app_mode': 'winner-takes-all',
                    'PC_map_id': 602, 'PC_resource_version': pc['summary']['resource_version'],
                    'base_regions_compared': 14, 'base_regions_within_1mm': len(matching),
                    'base_regions_different': 0, 'S4_regions_inherited_from_S3': 4,
                    'S4_post_event_activation_verified': False,
                    'saved_browser_or_electron_store_read': False},
        'calibration': {'matrix_world_xy_cm_to_tool_latlng': matrix.tolist(),
                        'method': 'existing_five_objective_actor_origin_registration',
                        'fitted_against_this_comparison': False,
                        'native_PC_map_projection_verified': False},
        'region_comparisons': comparisons, 'objective_markers': objectives,
        'S4_regions': stage_four_regions,
        'S4_objective_labels': [p['name'] for p in stages['S4']['points']],
        'S4_C1_respawn_marker': c1_location,
        'S4_C2_marker': {'equals_S3_marker': True, 'PC_actor_origin_registration': c2_baseline},
        'S4_spawn_markers': s4_spawn_checks,
        'S4_PC_source_checks': event['S4_source_checks'],
        'source': {
            'app_root': str(APP), 'app_region_snapshot': snapshot['source'],
            'app_PC_S1_snapshot': pc_snapshot['source'],
            'pc_data_file': str(pc_file), 'pc_data_sha256': hashlib.sha256(pc_file.read_bytes()).hexdigest(),
            'pc_level_header_sha256': pc['level_header_sha256'], 'pc_level_payload_sha256': pc['level_payload_sha256'],
            'app_loaded_file_sha256': application['source_file_sha256'],
            'calibration_source_file': str(calibration_source),
            'geometry_library': {'shapely': shapely.__version__, 'geos': shapely.geos_version_string},
        },
    }
    write_json(OUTPUT / 'app-runtime-snapshot.json', application)
    write_json(OUTPUT / 'comparison.json', result)
    figure = draw_s1(s1)
    reborn_latlng = to_tool(np.array(event['anchor_reborn_geometry']['world_xyz_ue_cm'])[:, :2])
    s4_figure = draw_s4(stages['S4'], reborn_latlng, c1_location)
    write_report(result, figure, s4_figure)
    for filename, digest in application['source_file_sha256'].items():
        assert hashlib.sha256((APP / filename).read_bytes()).hexdigest() == digest
    print(json.dumps(result['summary'], ensure_ascii=False, indent=2))
    print('Current S1 pointwise maximum distance in meters', s1['geometry']['pointwise_max_distance_m'])
    print('Report', REPORT)


def write_report(result, figure, s4_figure):
    data_link = (OUTPUT / 'comparison.json').as_posix()
    runtime_link = (OUTPUT / 'app-runtime-snapshot.json').as_posix()
    event_link = (AUDIT / 'pc-ember-commander-c1-event.json').as_posix()
    redeploy_lua = (PC / 'named-commander-resources/decompiled-lua/BreakthroughRedeploySectorAnchorPointView.lua').as_posix()
    max_marker = max(p['registration_residual_m'] for p in result['objective_markers'])
    matching = [r for r in result['region_comparisons'] if r['geometry']['within_1mm_pointwise']]
    max_region = max(r['geometry']['pointwise_max_distance_m'] for r in matching)
    s1 = next(r for r in result['region_comparisons'] if r['stage'] == 'S1' and r['kind'] == 'sector_activity')
    rows = []
    for region in result['region_comparisons']:
        label = REGION_NAMES[region['kind']]
        if region['kind'] == 'objective_capture':
            label = region['label'] + ' ' + label
        status = '吻合，误差小于 1 mm' if region['geometry']['within_1mm_pointwise'] else '坐标存在差异'
        rows.append(f"| {region['stage']} | {label} | {region['app_point_count']} | {region['pc_point_count']} | {status} |")
    body = [
        '# 烬区胜者为王区域与 PC 指挥官资源对标',
        '',
        f"对照日期为 2026-11-10。当前应用源码位于 `{APP_2D.as_posix()}`，模式为 `pc / winner-takes-all`，模式存储版本为 {result['summary']['app_mode_storage_version']}。通过应用现有 `loadModeConfigStore` 和 `buildRuntimeModeData` 入口生成内置运行配置，区域校验返回零项问题。本次读取范围为当前源码生成的内置配置，用户独立编辑的浏览器或 Electron 存档需要以对应存档另行比较。",
        '',
        f'PC 基准来自 `D:\\Delta Force\\Delta Force`，资源版本为 `1.101.37119.18.19`。已核实 `MatchModeID=213602704 / MatchSubMode=70 / MapID=602` 的指挥官入口及关卡引用。S1 已应用 PC 的 35 点据点活动区，S1–S3 的 14 条边界全部在 1 mm 内逐点吻合。S4 的四条区域由 S3 复制，事件后的实际启用状态仍待原生逻辑核实。[完整对照数据]({data_link})',
        '',
        '| 阶段 | 区域 | 应用顶点 | PC 顶点 | 结果 |',
        '| --- | --- | ---: | ---: | --- |',
        *rows,
        '',
        f'14 条吻合边界的最大逐点 XY 距离为 {max_region:.9f} 米。对照保留原点序，使用应用现有五据点仿射标定将应用坐标还原至 UE 世界 XY 米坐标。更新后的应用基础区域与 PC 基准均为 349 点。[应用运行配置快照]({runtime_link})',
        '',
        '## S1 已应用 PC 边界',
        '',
        f"更新前的共用轮廓包含 40 点。按原序删除原数组第 8–12 点后，剩余 35 个原始 XYZ 坐标与 PC 资源逐点完全相同。旧轮廓折返造成约 {s1['previous_shared_boundary']['geometry']['sampled_symmetric_boundary_distance_m']:.2f} 米的最大边界偏离，二维自交位置约为 UE `(795.859, -923.817)` 米。现用 PC 35 点轮廓通过二维多边形有效性检查。",
        '',
        '现用 S1 路径为 `src/config/emberPcWinnerS1.json` 的 `frontline`，PC 基准组件为 `Cracked_Breakthrough.PersistentLevel.Sector_S1_1.SectorSplineAreaComponent`。独立快照保存 PC 原始 XYZ、包路径、资源哈希和沿用的标定矩阵，经 `withEmberPcWinnerS1Region` 接入 PC 胜者默认配置。',
        '',
        'v46 一次性迁移替换旧存档的 PC 胜者烬区 S1 防线坐标，保留实体 UID、名称、样式和用户备注。缺少防线时创建新防线并避开已有 UID。迁移后继续使用正常编辑和导入流程，后续加载保留用户提供的坐标。',
        '',
        f'![S1 更新前后的边界叠加]({figure.as_posix()})',
        '',
        '叠加图沿用应用现有底图和坐标配准。边界距离按 UE 世界 XY 计算，线段采样间隔最大为 0.25 米，连续边界最大距离的采样误差上界为 0.125 米。更新前的 40 点及已删除五点保存在对照 JSON 的 `previous_shared_boundary` 中。',
        '',
        '## 据点标点、占领区和复活范围',
        '',
        f'A、B1、B2、C1、C2 的五个占领区均与 PC 基准吻合。五个地图标点对应 `Objective_Point*` 的演员原点，沿用既有标定后的最大残差约为 {max_marker:.4f} 米。这五点参与了原有标定，因此该残差反映配准一致性。PC 数据中的 `CenterActor` 是另一个引用对象，坐标与演员原点分别保存在对照文件中。',
        '',
        '应用的 `zone / frontline` 表示阶段据点活动区，对应 `BP_BattleSector.SectorSplineAreaComponent`。单个据点的占领区使用 `BP_BattleSectorAnchor.SectorSplineAreaComponent`。PC 据点另存 `SectorRebornSplineAreaComponent` 复活范围，应用当前以复活标点表示部署入口。',
        '',
        '## S4 与 C1 爆破后状态',
        '',
        '| 项目 | 当前应用 | PC 对标状态 |',
        '| --- | --- | --- |',
        '| 据点活动区／阶段防线 | 复制 S3，9 点 | 坐标等于 PC S3，爆破后启用状态待核实 |',
        '| 攻方活动区 | 复制 S3，32 点 | 坐标等于 PC S3，爆破后启用状态待核实 |',
        '| 守方活动区 | 复制 S3，4 点 | 坐标等于 PC S3，爆破后启用状态待核实 |',
        '| C2 占领区 | 复制 S3，36 点 | 几何吻合，爆破后状态继承待核实 |',
        '| 据点列表 | C2 | 依据用户确认的爆破后阶段定义 |',
        '| C1大仓 | 攻方复活标点，另有一个攻方复活点 | 标点落在 PC C1 占领区及据点复活范围内部 |',
        '',
        f"S4 由 `src/config/emberStageFour.ts` 生成，已有存档通过 v43/v44 迁移。C1大仓的工具坐标为 `(-112.5, 128.12686005466207)`，换算后的 UE 世界 XY 约为 `(1053.395, -1035.855)` 米，位于 PC C1 占领区和据点复活范围内。标点距最近的 Camp0 小型复活候选区约 {result['S4_C1_respawn_marker']['nearest_Camp0_candidate']['distance_to_polygon_m']:.3f} 米，具体玩家落点仍取决于运行时内外圈区域选择。",
        '',
        f"C1大仓标点位于现用 S4 攻方活动区外，距该区域约 {result['S4_C1_respawn_marker']['distance_to_PC_S3_attack_polygon_m']:.3f} 米。其余一个攻方标点和两个守方标点均落在同阵营的 PC S3 活动区内。S4 的 C2 标点与 S3 一致，已关联到 PC C2 演员原点。爆破后是否扩展攻方活动区、怎样启用 C1 复活范围，需要结合底层状态切换核实。",
        '',
        f'![S4 当前区域与 C1 复活范围]({s4_figure.as_posix()})',
        '',
        f'PC 的 `Cracked_BigEvent_Commander / MapId=602` 和 C1 绑定触发器已核实。触发器卸载 `Cracked_Warehouse`，加载 `Cracked_AfterLevelution_HD`，并引用 `Cracked_Levelution_HD` 序列。指挥官事件行保存 `EventTriggerTimes=1200`、延迟 4 秒、持续 20 秒和 `IsAfterBigEventForceRebornOuter=1`。`IsAfterBigEventCoorAnchorOccupy=0` 与 `IsAfterBigEventRemoveCoorAnchor=0` 的原生整数语义仍待还原。[C1 事件与本轮 S4 核查]({event_link})',
        '',
        '本轮继续检查了 C 阶段全部边界组件。主防线为 9 点，攻方为 32 点，守方为 4 点。`ExtraSectorSplineAreaComponent` 的三个局部控制点与 `BP_BattleSector` 默认控制点一致，局部范围约 1 × 1.5 米，实例插值为线性。C 阶段显示边界及攻守高度、显示边界组件的实例属性均只保存附件和 Tick 设置。',
        '',
        '爆破后 `Cracked_AfterLevelution_HD` 的 38 个导出对象及 `Cracked_Levelution_Forbrokenprocess` 的 7 个导出对象均完成属性解析，战区、阵营活动区、据点、复活区和样条组件的导出数量为 0。前者包含破损仓库、碰撞、特效及重置委托，后者包含场景和碰撞对象。这些检查覆盖两个子关卡的序列化内容，运行时边界赋值仍待核实。',
        '',
        f'当前提取的 50 个 PC Lua 文件均成功解码。`BreakthroughRedeploySectorAnchorPointView` 监听 `OnRspSectorAnchorOwnerCampChanged` 并用 `CanBeClicked()` 刷新部署可选状态，`BreakthroughSplineAreaView` 将样条控件交给 `SetSplineAreaWidget`。C1 爆破后归属赋值、复活资格和边界切换的底层函数实现仍待还原，S4 的四条实战区域继续标记为待验证。[PC 部署界面回调]({redeploy_lua}:273)',
        '',
        '## 来源和复现',
        '',
        f'PC 专用 S1 快照记录 `modeBindingVerified=true`，其余 13 条现用边界已与同一 PC 指挥官关卡逐点核对。对照 JSON 记录所有被加载应用模块的 SHA-256、PC 关卡哈希和标定矩阵。C1 事件 JSON 的 `S4_source_checks` 保存本轮组件、子关卡和 Lua 行号及来源哈希。[对照 JSON]({data_link})',
        '',
        '运行环境使用项目 `.venv`，依赖 NumPy、Shapely 2.1.2、Matplotlib 3.10 和 Pillow。复现命令如下。',
        '',
        '```powershell',
        f'Set-Location "{APP_2D}"',
        'node scripts\\sync-ember-client-regions.cjs --pc-winner --check',
        f'Set-Location "{APP_3D}"',
        '.\\.venv\\Scripts\\python.exe -B -X utf8 scripts\\compare_pc_ember_app_regions.py',
        '```',
        '',
    ]
    REPORT.write_text('\n'.join(body), 'utf-8')


if __name__ == '__main__':
    main()
