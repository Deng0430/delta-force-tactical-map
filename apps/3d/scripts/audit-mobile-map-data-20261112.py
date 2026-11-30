"""Audit retained Android evidence and compare it to read-only 2D defaults.

No application configuration, user browser storage or Obsidian notes are edited.
The source APK/backup vintage is recorded; PC-contained Mobile variants are not
silently substituted for Android-origin evidence.
"""
from pathlib import Path as _WorkspacePath
import sys as _workspace_sys
_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))
from workspace_paths import APP_2D, APP_3D, CURATED, resource_path
import collections
import hashlib
import json
from pathlib import Path
import re
import struct

import numpy as np

from project_paths import PROJECT_ROOT, RESOURCES
from pc_unreal_values import Values
from inspect_cracked_detail import component_matrix
from read_plain_unreal_packages import read_package
from list_plain_pak_assets import Cursor

OUT=RESOURCES/'pc-1.101.37119.18/map-audits-20261112/mobile'
APP=Path(str(APP_2D))
ANDROID=APP/'source/手游提取资源'
ANDROID_TMP=APP/'tmp/mobile-resource-audit-20261109'
COMMON=ANDROID/'烬区/载具刷新/PC指挥官_MapID602/公共模板与冷却配置/完整配置表'
MAPS={'ascent':('攀升',54,601),'flashpoint':('临界点',75,603),'stormeye':('风暴眼',302,608)}
ICON_IDS={'m1a4zztk':1101001,'aakfc':1101002,'fkc':1101002,'g1bzc':1101003,'lstjp':1101004,
          'qxtk':1101005,'sxzjc':1101006,'orvtjc':1102001,'losvjpc':1103012,'atvqdxc':1103007,
          'cfz':1201001,'mtt':1201002,'ucb9597':1201003,'tjzsj':1301002,'xnzsj':1301005,
          'zczsj':1301005,'f45azdj':1301007,'ymfg':1301008}


def load(path):return json.loads(path.read_text('utf-8-sig'))
def save(name,value):
    OUT.mkdir(parents=True,exist_ok=True)
    (OUT/name).write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')
def digest(path):
    with path.open('rb') as h:return hashlib.file_digest(h,'sha256').hexdigest()


class AndroidValues(Values):
    def value(self,prop,depth=0):
        if prop['type']=='TextProperty' and self.data[prop['data_offset']+4]==11:
            cur=Cursor(self.data,prop['data_offset']);flags,history=cur.number('I'),cur.number('b')
            result=dict(flags=flags,history=history,string_table=self.fname(cur),key=cur.string())
            if cur.pos!=prop['data_offset']+prop['size']:
                result['trailing_hex']=self.data[cur.pos:prop['data_offset']+prop['size']].hex()
            return result
        return super().value(prop,depth)


def retained_android_geometry():
    root=RESOURCES/'maps/derail/plain-main'
    metadata=load(root/'package-metadata.json');report=load(root/'report.json')
    records={r['output']:r for r in report['records'] if 'output' in r}
    selected=[]
    for p in metadata['packages']:
        worlds=[e['name'] for e in p['exports'] if e['class']=='/Script/Engine.World']
        if worlds==['Derail_Breakthrough'] or worlds==['NavalBattle_VehicleStationAir']:
            selected.append(p)
    result=dict(source_platform='Android_ASTCClient',apk_version='1.201.37117.67',
        original_tar_currently_present=False,scope='Retained and hash-verified Android base level; not live-match observation',
        commander_606_level_binding_independently_verified=False,packages=[],regions=[],stages=[],objectives=[],
        deployment_hubs=[],deployment_links=[],vehicle_spawners=[],vehicle_refresh_actors=[],air_vehicle_service_points=[])
    for package in selected:
        header_path=root/package['source'];body_path=root/package['export_source']
        for path in (header_path,body_path):
            assert digest(path)==records[path.name]['sha256']
        header=header_path.read_bytes();body=body_path.read_bytes();p,fname,resolve=read_package(header)
        assert package['export_pair_verified'] and len(body)==package['expected_export_bytes']
        p['asset_path']=next((n for n in p['names'] if n.startswith('/Game/Maps/') and n.endswith('/'+next(e['name'] for e in p['exports'] if e['class']=='/Script/Engine.World'))),None)
        # Reuse the verified tag boundaries, then decode the previously opaque
        # array, spline and text-reference values without guessing translations.
        for new,old in zip(p['exports'],package['exports']):new['properties']=old.get('properties',[])
        decoder=AndroidValues(body,fname,resolve)
        values={i:{t['name']:decoder.value(t) for t in e['properties'] if t['name']!='TriangleList'}
                for i,e in enumerate(p['exports'],1)}
        paths={resolve(i):i for i in values}
        def idx(ref):
            if ref in paths:return paths[ref]
            if ':' in ref:
                asset,suffix=ref.split(':',1);key=asset.rsplit('.',1)[-1]+'.'+suffix
                if key in paths:return paths[key]
            raise ValueError('Unresolved local Android reference '+ref)
        def xyz(i):
            ref=values[i].get('RootComponent')
            n=idx(ref) if ref else i
            return component_matrix(p,n)[:3,3].tolist()
        def region(owner,field,kind,stage,objective=None):
            ref=values[owner].get(field)
            if not ref:return None
            component=idx(ref);v=values[component]
            curves=v.get('SplineCurves',{});points=curves.get('Position',{}).get('Points',[])
            local=np.asarray([q['OutVal'] for q in points],np.float64)
            modes=sorted({q['InterpMode'] for q in points})
            matrix=component_matrix(p,component)
            transformed=local@matrix[:3,:3].T+matrix[:3,3] if len(local) else np.empty((0,3))
            cached=v.get('WorldSplinePoint')
            world=np.asarray(cached,np.float64) if isinstance(cached,list) and len(cached) else transformed
            error=float(np.abs(world-transformed).max()) if world.shape==transformed.shape and len(world) else None
            entry=dict(stage_id=stage,objective=objective,kind=kind,reference_field=field,
                       actor_export=owner,actor=p['exports'][owner-1]['name'],component_export=component,
                       component_path=ref,world_xyz_ue_cm=world.tolist(),world_xyz_m=(world/100).tolist(),
                       interpolation_modes=modes,point_count=len(world),cached_vs_transform_difference_cm=error,
                       linear_control_polygon_is_boundary=modes==['CIM_Linear'],source_record=package['record'])
            result['regions'].append(entry);return entry
        world_settings=[values[i] for i,e in enumerate(p['exports'],1) if e['class']=='/Script/DFMGameplay.DFMWorldSettings']
        result['packages'].append(dict(world=next(e['name'] for e in p['exports'] if e['class']=='/Script/Engine.World'),
            record=package['record'],path=p['asset_path'],header_file=str(header_path),export_file=str(body_path),
            header_sha256=digest(header_path),export_sha256=digest(body_path),record_hashes_verified=True,
            world_settings=world_settings,source_pak=report['summary']['pak']))
        for i,e in enumerate(p['exports'],1):
            if not e['class'].endswith('BP_BattleSector_C'):continue
            v=values[i];stage=v['SectorID'];entry=dict(sector_id=stage,actor=e['name'],properties=v,objectives=[])
            for field in ('SectorSplineAreaComponent','ExtraSectorSplineAreaComponent','DisplaySectorSplineAreaComponent'):
                region(i,field,'sector_frontline_activity',stage)
            for ref in v.get('CampSectors',[]):
                ci=idx(ref);camp=values[ci];side='attack' if camp.get('OwnerCamp',0)==0 else 'defense'
                for field in ('SectorSplineAreaComponent','HeightSectorSplineAreaComponent','DisplaySectorSplineAreaComponent'):
                    region(ci,field,side+'_activity',stage)
                for hub_ref in camp.get('SpawnAreaHubs',[]):
                    hi=idx(hub_ref);hub=values[hi]
                    for ref in hub.get('VehicleSpawners',[]):
                        si=idx(ref)
                        result['deployment_links'].append(dict(sector_id=stage,side=side,hub=p['exports'][hi-1]['name'],
                            hub_xyz_ue_cm=xyz(hi),spawner_actor=p['exports'][si-1]['name'],spawner_id=values[si].get('SpawnerID'),
                            spawner_xyz_ue_cm=xyz(si),hub_name_reference=hub.get('Name')))
            for ref in v.get('SectorAnchors',[]):
                oi=idx(ref);ov=values[oi];icon=ov.get('NameInIcon',p['exports'][oi-1]['name'])
                centre=idx(ov['CenterActor']) if ov.get('CenterActor') else oi
                objective=dict(sector_id=stage,actor=p['exports'][oi-1]['name'],icon=icon,name_reference=ov.get('Name'),
                               world_xyz_ue_cm=xyz(centre),properties=ov)
                result['objectives'].append(objective);entry['objectives'].append(icon)
                for field in ('SectorSplineAreaComponent','HeightSectorSplineAreaComponent','DisplaySectorSplineAreaComponent'):
                    region(oi,field,'objective_capture',stage,icon)
            result['stages'].append(entry)
        for i,e in enumerate(p['exports'],1):
            v=values[i]
            if 'SpawnerID' in v:
                result['vehicle_spawners'].append(dict(actor=e['name'],export=i,class_name=e['class'],spawner_id=v['SpawnerID'],
                                                       world_xyz_ue_cm=xyz(i),properties=v))
            if e['class'].endswith('BP_SpawnAreaHub_C'):
                result['deployment_hubs'].append(dict(actor=e['name'],world_xyz_ue_cm=xyz(i),properties=v))
            if 'VehicleRefreshRule' in e['class']:
                result['vehicle_refresh_actors'].append(dict(actor=e['name'],properties=v))
            if 'DFInteractableComponent_VehicleSupplyStation' in e['class']:
                owner=e['outer'];actor=p['exports'][owner-1]
                result['air_vehicle_service_points'].append(dict(actor=actor['name'],class_name=actor['class'],
                    world_xyz_ue_cm=xyz(owner),component_properties=v,actor_properties=values[owner],
                    source_world='NavalBattle_VehicleStationAir',purpose='aircraft repair/resupply station; not a vehicle airdrop spawn'))
    result['summary']=dict(stages=len(result['stages']),objectives=len(result['objectives']),regions=len(result['regions']),
        deployment_hubs=len(result['deployment_hubs']),deployment_links=len(result['deployment_links']),
        ordinary_and_camp_spawner_actors=len(result['vehicle_spawners']),refresh_rule_actors=len(result['vehicle_refresh_actors']),
        air_vehicle_service_points=len(result['air_vehicle_service_points']))
    save('mobile-derail-gameplay.json',result)
    return result


def native_tables(geometry):
    file=ANDROID/'配置数据/原始解析/已解析完整数据表.json';tables=load(file)
    table=next(t for t in tables if t['asset_path']=='../../../DeltaForce/Content/DataTables/BattleField/BreakthroughVehicleSpawnerTable.uasset')
    overlay=next(t for t in tables if '/R13N/Common/PC/' in t['asset_path'])
    indexed=load(ANDROID_TMP/'indexed-manifest.json');manifest={r['output']:r for r in indexed}
    provenance=[]
    for suffix in ('.uasset','.uexp'):
        relative=str(Path(table['source']).with_suffix(suffix));entry=manifest[relative]
        path=ANDROID_TMP/relative
        assert digest(path)==entry['sha256'] and (entry['packed_sha1_matches'] or entry['unpacked_sha1_matches'])
        provenance.append(dict(file=str(path),asset_path=entry['asset_path'],sha256=entry['sha256'],pak=entry['pak'],bytes=entry['bytes']))
    templates=load(COMMON/'VehicleSpawnerCommonInfoOfTemplateTable.json')
    assert templates['end_verified'] and not templates['unknown_fields']
    for raw in templates['raw_files']:assert digest(ANDROID/raw['path'])==raw['sha256']
    by_template={r['Template']:r for r in templates['rows']}
    names={v['key']:v['value']['VehicleName'] for r in templates['rows'] for v in r['CommonInfoOfVehicles']}
    names.update({1301005:'侦察直升机',1301008:'运输机',1101006:'两栖装甲运输车'})
    actors=collections.defaultdict(list)
    for actor in geometry['vehicle_spawners']:actors[actor['spawner_id']].append(actor)
    extra=load(COMMON/'BreakthroughTableExtra.json')
    result=dict(source_platform='Actual Android source assets, not PC-installation Mobile variant',
        source_apk_version='1.201.37117.67',spawner_table_patch=provenance[0]['pak'],source_file=str(file),
        table_path=table['asset_path'],table_end_verified=table['end_verified'],unknown_fields=table['unknown_fields'],
        source_payload_hash_checks=provenance,template_source={k:v for k,v in templates.items() if k not in ('rows','properties')},
        runtime_activation_and_reset_verified=False,rows={})
    for map_id,(label,attack,winner) in MAPS.items():
        for mode,native_id in (('attack-defense',attack),('winner-takes-all',winner)):
            row=next(r for r in table['rows'] if r['MapID']==native_id)
            parsed=[];configurations=[]
            for branch,template_field,sector_field in (('standard','StandardTemplate','StandardSpawnerSectorData'),
                ('activity','ActivityTemplate','ActivitySpawnerSectorData'),('camp','CampTemplate','CampSpawnerDataSectorData')):
                template=by_template.get(row[template_field]);template_values={v['key']:v['value'] for v in template['CommonInfoOfVehicles']} if template else {}
                for stage,sector in enumerate(row[sector_field],1):
                    for camp in sector['SpawnersOfCamp']:
                        for vehicle in camp['value']['SpawnersOfVehicle']:
                            v=vehicle['value'];vid=vehicle['key'];spawners=v['SpawnersData']
                            configuration=dict(stage_array_index=stage-1,stage=f'S{stage}',side='attack' if camp['key']==0 else 'defense',
                                camp_key=camp['key'],branch=branch,vehicle_id=vid,source_vehicle_name=v['VehicleName'],
                                resolved_template_vehicle_name=names.get(vid),spawner_reference_count=len(spawners),
                                single_use=v['bIsSingleUse'],max_number_for_single_use=v['MaxNumberForSingleUse'],
                                template_id=row[template_field],template_values=template_values.get(vid),
                                empty_spawner_list_is_not_a_deployable_vehicle=not bool(spawners))
                            configurations.append(configuration)
                            for s in spawners:
                                matches=[a for a in actors.get(s['SpawnerID'],[]) if ('CampVehicle' in a['class_name'])==(branch=='camp')]
                                parsed.append(dict(**configuration,spawner_id=s['SpawnerID'],spawner_config=s,
                                    matched_android_level_actors=matches if map_id=='brokentrack' else [],
                                    position_verified_from_android_source=map_id=='brokentrack' and len(matches)==1,
                                    effective_cooldown_source='self_info' if s.get('bIsUseSelfGovernedInfo') else 'selected_template',
                                    effective_template_values=s.get('SelfInfo') if s.get('bIsUseSelfGovernedInfo') else template_values.get(vid)))
            mode_rows=[r for r in extra['rows'] if r.get('MapID')==native_id]
            result['rows'][f'{map_id}:{mode}']=dict(map=label,map_id=map_id,mode=mode,native_map_id=native_id,
                source_row_name=row['row_name'],raw_row=row,configurations=configurations,spawner_references=parsed,
                commander_mode_extra_rows=mode_rows,android_table_pc_overlay_row=next((r for r in overlay['rows'] if r['MapID']==native_id),None),
                mobile_and_pc_overlay_semantically_equal=row==next((r for r in overlay['rows'] if r['MapID']==native_id),None))
    save('mobile-native-vehicle-tables.json',result);return result


def comparisons(native,geometry):
    app=load(OUT/'app-route-snapshot.json');result={}
    for mid,(name,ad,wta) in MAPS.items():
        cases={}
        for mode in ('attack-defense','winner-takes-all'):
            source=native['rows'][mid+':'+mode];runtime=app['maps'][mid]['modes'][mode]['runtime']['map']
            native_standard=collections.defaultdict(collections.Counter)
            configuration_by_key={}
            for c in source['configurations']:
                if c['branch']!='standard' or c['spawner_reference_count']==0:continue
                key=(c['stage'],c['side']);native_standard[key][c['vehicle_id']]+=c['spawner_reference_count']
                configuration_by_key[c['stage'],c['side'],c['vehicle_id']]=c
            app_standard=collections.defaultdict(collections.Counter);entries=collections.defaultdict(list)
            for stage,sides in runtime['deploy'].items():
                for side,vehicles in sides.items():
                    for v in vehicles:
                        vid=ICON_IDS.get(v['icon'],v['icon']);app_standard[stage,side][vid]+=v['num'];entries[stage,side,vid].append(v)
            deployments=[]
            for stage,side in sorted(set(native_standard)|set(app_standard)):
                for vid in sorted(set(native_standard[stage,side])|set(app_standard[stage,side]),key=str):
                    cfg=configuration_by_key.get((stage,side,vid));app_entries=entries[stage,side,vid]
                    deployments.append(dict(stage=stage,side=side,vehicle_id=vid,source_name=cfg['source_vehicle_name'] if cfg else None,
                        resolved_name=cfg['resolved_template_vehicle_name'] if cfg else None,
                        source_spawner_reference_count=native_standard[stage,side][vid],application_deploy_quantity=app_standard[stage,side][vid],
                        same_spawner_count_and_app_quantity=native_standard[stage,side][vid]==app_standard[stage,side][vid],
                        quantity_semantics_note='Spawner count and UI quantity are different native concepts; disagreement is a review item, not automatically a runtime bug',
                        native_single_use=cfg['single_use'] if cfg else None,native_single_use_limit=cfg['max_number_for_single_use'] if cfg else None,
                        native_template=cfg['template_values'] if cfg else None,application_entries=app_entries))
            cases[mode]=dict(native_map_id=source['native_map_id'],application_stages=len(runtime['stages']),
                native_spawner_stage_arrays=len(source['raw_row']['StandardSpawnerSectorData']),
                application_objectives=sum(len(s['points']) for s in runtime['stages']),
                application_explicit_refresh_rules=len(runtime['vehicleRefreshRules']),
                application_legacy_stage_refresh_annotations=[dict(stage=s['id'],attack=s['attackVehicles'],defense=s['defenseVehicles']) for s in runtime['stages']],
                application_refresh_rules=runtime['vehicleRefreshRules'],native_camp_references=[s for s in source['spawner_references'] if s['branch']=='camp'],
                deployment_comparison=deployments,application_air_and_supply_props=[p for p in runtime['props'] if any(s in p['name'] for s in ('补给','维修','空投'))],
                live_user_storage_examined=False)
        result[mid]=dict(map=name,modes=cases,
            actual_android_geometry_available=False,
            geometry_scope='No retained actual Android main-level payload found for this map',
            application_icon_to_native_id_mapping=ICON_IDS,
            mapping_caveat='Boat variants and transport aircraft icons need independent identity confirmation; vehicle-slot counts and UI quantities are not the same quantity',
            data_source_warning='Android source is the retained 2026-11-09 backup/APK vintage, not a 2026-11-12 live-match verification')
    save('mobile-application-comparison.json',result);return result


def summary(native,compare):
    lines=['# 攀升／临界点／风暴眼：移动端来源审计摘要','',
           '用户已将第三张地图从断轨更正为风暴眼；本摘要只覆盖攀升、临界点、风暴眼。','',
           '## 证据口径','',
           '- 真正手游来源：保留的 Android ASTC 补丁 `1.201.37114.81.428_Android_ASTC_37542_P.pak`，普通 `Content/DataTables/BattleField/BreakthroughVehicleSpawnerTable` 的 35 行完整表；目标 6 行均存在。不是把 PC 安装内的 Mobile 变体当手游。',
           '- 该表头／表体保留在 `map-tools/tmp/mobile-resource-audit-20261109/indexed/`，本次核对原始保存摘要 SHA-256 和当时记录的 Pak SHA-1；解析至表尾且未识别字段为空。',
           '- 公共模板来自 Android APK `1.201.37117.67` 的 `main.obb.png` 内 pakchunk2，10 个模板／179 条车型配置；逐一核对原始资源文件 SHA-256。补丁与 APK 保存日期为 2026-11-09 一轮，不是实时对局或 2026-11-12 最新手游认证。',
           '- 原始手机 TAR 已删除。现存已解析关卡元数据覆盖烬区、断轨、断层和斗兽场；目标三图的真实手游主关卡目前未找到。因此本轮能核实六份载具生成／条件表，但不能为三图捏造 Android 占领区、活动区、部署坐标或空中补给点坐标。',
           '- 源表 `R13N/Common/PC/...` 覆盖是同一 Android 包里的 PC 覆盖，不等于当前电脑安装中的 PC 表；已经另存于 JSON 作来源区分。',
           f'- 2D 对照是 `{APP_2D.as_posix()}` 当前代码在空存档情况下的实际路由／默认模式配置，未读取、更改用户浏览器 localStorage；用户编辑覆盖仍可能不同。','',
           '## 读数限制','',
           '原生 `SpawnersData` 长度是生成器引用数，`bIsSingleUse/MaxNumberForSingleUse` 是另一组额度字段；2D 的 `num` 不能直接等同二者。比较表中的“不一致”只是核对项，不自动等于线上部署数量 BUG。原生 `VehicleCD/SelfVehicleCD` 分别保留，未把模板冷却直接当作当前线上计时结果。',
           '载具身份优先保留 ID、模板名与源行文字三者；其中源表确有文字与 ID 冲突，不能只按 `VehicleName` 配图。冲锋舟／武装冲锋艇、运输机等通用应用图例与原生 ID 的身份映射仍需要独立确认。','']
    for mid,(name,ad,wta) in MAPS.items():
        lines+=['## '+name,'',f'普通攻防 MapID={ad}；指挥官／胜者 MapID={wta}。','',
                '| 数据项 | 2D 手游攻防 | 2D 手游胜者 | 原生手游证据 |','|---|---:|---:|---|']
        a=compare[mid]['modes']['attack-defense'];w=compare[mid]['modes']['winner-takes-all']
        snap=load(OUT/'app-route-snapshot.json')['maps'][mid]['modes']
        def entry_count(mode):return sum(len(v) for s in snap[mode]['runtime']['map']['deploy'].values() for v in s.values())
        lines += [f'| 阶段数 | {a["application_stages"]} | {w["application_stages"]} | 生成表阶段数组：攻防 {a["native_spawner_stage_arrays"]}，指挥官 {w["native_spawner_stage_arrays"]} |',
                  f'| 据点条目 | {a["application_objectives"]} | {w["application_objectives"]} | 无本图真手游主关卡几何，不能据表替代 |',
                  f'| 部署车型条目 | {entry_count("attack-defense")} | {entry_count("winner-takes-all")} | 六行原生标准分支完整展开，含生成器 ID、额度、模板与条件 |',
                  f'| 结构化刷新规则 | {a["application_explicit_refresh_rules"]} | {w["application_explicit_refresh_rules"]} | 另需看旧式 `stage.attackVehicles`，0 不等于地图完全没有刷新注记 |','']
        for mode,label in (('attack-defense','普通攻防'),('winner-takes-all','指挥官／胜者')):
            row=native['rows'][mid+':'+mode];case=compare[mid]['modes'][mode]
            lines+=['### '+label,'',f'来源表行：`{row["source_row_name"]}`。标准模板 `{row["raw_row"]["StandardTemplate"]}`；阵营条件模板 `{row["raw_row"]["CampTemplate"]}`。','',
                    '| 源阵营生成器／载具 ID | 来源文字／按 ID 的模板身份 | 显式条件 | 模板冷却原值（Vehicle / Self） |','|---|---|---|---|']
            unique={}
            for ref in case['native_camp_references']:
                key=(ref['vehicle_id'],ref['spawner_id'],json.dumps(ref['spawner_config']['SpawnerActiveConditionInfoMap'],sort_keys=True))
                unique.setdefault(key,ref)
            for ref in unique.values():
                chunks=[]
                for group in ref['spawner_config']['SpawnerActiveConditionInfoMap']:
                    for condition in group['value']['BattleFieldSpawnerActiveConditionInfoMap']:
                        chunks.append(f'外键{group["key"]}：{condition["key"].split("::")[-1]}={condition["value"]:g}')
                cd=ref['effective_template_values'] or {}
                lines.append(f'| `{ref["spawner_id"]}` / {ref["vehicle_id"]} | {ref["source_vehicle_name"]} / {ref["resolved_template_vehicle_name"]} | {"；".join(chunks) or "未序列化显式条件；不据此推断可用时机"} | {cd.get("VehicleCD","待核实")} / {cd.get("SelfVehicleCD","待核实")} |')
            lines += ['', '上表按生成器 ID＋车型＋条件去重；源阶段数组中重复引用保留在 JSON，不能相加为额外刷新次数，也未把条件映射的外层键擅自解释为固定阶段。','',
                     '| 阶段／阵营／车型 ID | 原生生成器数 | 2D `num` 合计 | 单次开关／额度 |','|---|---:|---:|---|']
            for d in case['deployment_comparison']:
                if d['same_spawner_count_and_app_quantity']:continue
                lines.append(f'| {d["stage"]} {d["side"]} {d["vehicle_id"]} {d["resolved_name"] or "应用侧图例"} | {d["source_spawner_reference_count"]} | {d["application_deploy_quantity"]} | {d["native_single_use"]} / {d["native_single_use_limit"]} |')
            lines+=['', '该表只列不同项。完整相同项、每条应用部署记录、模板双冷却、原始 `SelfInfo`、全部条件与原生完整行见 JSON。坐标与据点／活动区未由这些表恢复，不能套用 PC 几何冒充真手游。','']
        if mid=='ascent':
            lines+=['### 需要重点复核','',
                    '- 2D 胜者有 S5“尖塔坍塌·阶段5”，而原生 601 生成表保存四组标准阶段数组。这可能是事件后细分，不应简单删掉第五阶段；该事件的手游几何／运行时阶段继承尚未核实。',
                    '- 普通攻防旧式刷新注记：S1 ORV 为低于250票、S3为180票、S4为150票；Android普通行原始条件分别为230、170、140，S2的200一致。S4源行还出现车型ID1101002但文字“ORV”的冲突，不能直接按文字修改应用。',
                    '- 原生 601 的 S2守方有 ID1103012、但文字“ATV全地形车”的冲突；按模板 ID 是 LOSV。需核对真实载具身份后再决定名称／图例，不能仅按行文直接同步。','']
        elif mid=='flashpoint':
            lines+=['### 需要重点复核','',
                    '- Android 75/603 的 Camp 分支都存在 S1侦察直升机、S1/S2/S3 ORV 四个具名生成器；当前2D将部分无显式条件的Camp车型放在普通部署菜单，而不是结构化刷新规则中。分支差异不是单凭数量就能认定遗漏。',
                    '- 当前2D手游胜者的结构化刷新点／规则均为0；源603行的完整Camp配置已提取，但其正确部署入口、阶段激活与次数重置仍需核实。','']
        else:
            lines+=['### 需要重点复核','',
                    '- 当前2D手游攻防来自独立的 PC 一致性阶段／道具快照及手游部署快照；快照是早期官网PC/手游一致时固化，并不是本次 Android 原包实时同步结果。',
                    '- 当前2D手游胜者有8个刷新点、9条结构化规则；Android608的原始条件、生成器ID、单次额度已完整保留，可逐项复核。',
                    '- 部署数量比较中需先确认冲锋舟／武装冲锋艇／攻击艇的图例身份，避免因通用图标映射把同一船型当缺失或新增。','']
        supplies=collections.Counter(p['name'] for p in snap['attack-defense']['runtime']['map']['props'] if any(s in p['name'] for s in ('补给','维修','空投')))
        lines+=['### 区域、空中补给与空投的边界','',
                f'- 2D攻防相关道具名统计：`{dict(supplies)}`。仅有“载具补给站”通用名字不能证明是空中维修补给点。',
                '- 本图实际 Android 主关卡未在已保留材料中找到，故无独立真手游占领区／攻守／防线活动区几何、空中维修补给坐标或支援空投生成坐标；PC安装内Mobile变体若另外找到，必须单独标注其来源。',
                '- 空中载具维修／补给站与“阵地支援／载具空投”的生成点不是同一个概念，不能相互替代。','']
    lines+=['## 附件','',
            '- `app-route-snapshot.json`：正式2D内置手游默认数据，含实际模式路由后的runtime与override。',
            '- `mobile-native-vehicle-tables.json`：真手游六条完整生成表行、逐条分支展开、原始条件、模板双冷却及来源校验。',
            '- `mobile-application-comparison.json`：逐图逐模式部署／刷新字段对照；数值不一致保持“核对项”而非直接宣布线上BUG。',
            '- `mobile-source-coverage.json`：原始资料当前可用范围与未修改应用声明。','']
    (OUT/'移动端三图审计摘要.md').write_text('\n'.join(lines),encoding='utf-8')


def main():
    geometry={'vehicle_spawners':[]}
    native=native_tables(geometry);compare=comparisons(native,geometry)
    summary(native,compare)
    save('mobile-source-coverage.json',dict(original_android_tar_exists=(RESOURCES/'backup-20261109111225/com.tencent.tmgp.dfm.tar.bak').exists(),
        actual_android_main_levels={'ascent':False,'flashpoint':False,'stormeye':False},
        actual_android_vehicle_table_modes=list(native['rows']),app_default_snapshot=str(OUT/'app-route-snapshot.json'),
        extraction_bytes_written=sum(p.stat().st_size for p in OUT.glob('*.json')),game_installation_modified=False,application_modified=False))
    for mid,m in compare.items():
        print(mid,{mode:dict(source_map_id=c['native_map_id'],stage_arrays=c['native_spawner_stage_arrays'],
                  app_stages=c['application_stages'],standard_quantity_review_items=sum(not x['same_spawner_count_and_app_quantity'] for x in c['deployment_comparison']))
                  for mode,c in m['modes'].items()})
    print('NOTE: third map corrected by user from Derail to Stormeye; retained Derail diagnostics not included in final comparison')


if __name__=='__main__':main()
