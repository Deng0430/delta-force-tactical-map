"""Publish map-specific CSVs and Chinese audit sections for the Obsidian editor."""
import collections
import csv
import hashlib
import json
from pathlib import Path

import numpy as np

import audit_three_pc_maps_20261112 as base
import build_three_pc_map_audit_20261112 as audit

ROOT=base.ROOT


def csvfile(path,header,rows):
    with path.open('w',encoding='utf-8-sig',newline='') as handle:
        writer=csv.writer(handle);writer.writerow(header);writer.writerows(rows)


def condition_string(conditions):
    if not conditions:return '空条件Map（不据此推定兵力/时间刷新）'
    parts=[]
    for sector in conditions:
        for entry in sector['value'].get('BattleFieldSpawnerActiveConditionInfoMap',[]):
            key=entry['key'].split('::')[-1];value=entry['value']
            parts.append(f"条件键{sector['key']} / {key}={value:g}")
    return '；'.join(parts)


def table(lines,headers,rows):
    lines+=['','| '+' | '.join(headers)+' |','|'+'|'.join('---' for _ in headers)+'|']
    for row in rows:lines.append('| '+' | '.join(str(x).replace('|','／').replace('\n',' ') for x in row)+' |')
    lines.append('')


def main():
    evidence=[]
    for key,cfg in base.MAPS.items():
        folder=ROOT/key
        data=json.loads((folder/'pc-source-vs-current-2d.json').read_text('utf-8'))
        shared=json.loads((folder/'shared-gameplay.json').read_text('utf-8'))
        projection=data['projection']
        vehicle_rows=[];geometry_rows=[];hub_rows=[];station_rows=[]
        mode_labels={'attack-defense':'普通攻防','winner-takes-all':'胜者为王／指挥官'}
        for mode in data['modes']:
            source=json.loads((folder/(mode+'-vehicle-rules.json')).read_text('utf-8'))
            for row in source['records']:
                locations=row['physical_actors']
                info=row['effective_serialized_template_or_self_info'] or {}
                vehicle_rows.append([mode,row['map_id'] if 'map_id' in row else data['modes'][mode]['map_id'],row['stage_id'],row['sector_id'],
                    row['side'],row['branch'],row['vehicle_id'],row['vehicle_name'],row['table_vehicle_name'],row.get('vehicle_class'),
                    row['spawner_id'],row['physical_actor_match_count'],';'.join(a['actor'] for a in locations),
                    json.dumps([a['world_xyz_ue_cm'] for a in locations],ensure_ascii=False),
                    info.get('VehicleCD'),info.get('SelfVehicleCD'),row['single_use'],row['single_use_limit'],
                    condition_string(row['condition_map']),row['link_resolution'],row['is_empty_placeholder_spawner_id']])
            for row in data['modes'][mode]['region_comparisons']:
                geometry_rows.append([mode,row['stage'],row['kind'],row.get('source_label',''),row['source_actor'],
                    row.get('source_vertices'),row.get('application_vertices'),row.get('boundary_hausdorff_m'),
                    row.get('ordered_cyclic_pointwise_max_map_units',0)*projection['meters_per_map_unit'] if row.get('ordered_cyclic_pointwise_max_map_units') is not None else None,
                    row.get('equivalent_within_1cm'),row.get('difference','')])
        for link in shared['deployment_links']:
            hub_rows.append([link['sector_id'],link['camp'],link['hub_actor'],json.dumps(link['hub_name'],ensure_ascii=False),
                             *link['hub_world_xyz_ue_cm'],link['spawner_id'],link['spawner_actor'],link['spawner_class'],
                             *link['spawner_world_xyz_ue_cm']])
        for station in data['air_service']['stations']:
            nearest=station.get('application_nearest_props_by_mode',{}).get('winner-takes-all',{})
            station_rows.append([station['actor'],station['source_package'],station['target_mode_scope'],
                                 *station['world_xyz_ue_cm'],*station.get('projected_latlng',[None,None]),
                                 nearest.get('uid'),nearest.get('name'),nearest.get('distance_m'),False])
        csvfile(folder/'PC载具完整规则与坐标.csv',
            ['模式','MapID','阶段数组','SectorID','阵营','原生分支','VehicleID','VehicleDataTable名称','Spawner表名称','VehicleClass','SpawnerID',
             '物理演员匹配数','Actor候选','UE厘米坐标候选','模板VehicleCD秒','模板SelfVehicleCD秒','bIsSingleUse','MaxNumberForSingleUse',
             '原始条件字段','关联依据','空占位ID'],vehicle_rows)
        csvfile(folder/'PC占领区与活动区差异.csv',
            ['模式','应用对应阶段','区域类型','源据点标号','源Actor','源点数','应用点数','边界Hausdorff米','逐点循环最大误差米','1厘米内逐点相同','备注'],geometry_rows)
        csvfile(folder/'PC部署点与生成器关联.csv',
            ['SectorID','Camp','HubActor','Hub名称字段','HubX厘米','HubY厘米','HubZ厘米','SpawnerID','SpawnerActor','SpawnerClass','SpawnerX厘米','SpawnerY厘米','SpawnerZ厘米'],hub_rows)
        csvfile(folder/'PC空中载具补给点.csv',
            ['Actor','原关卡','模式关联范围','X厘米','Y厘米','Z厘米','应用lat','应用lng','最近应用图标UID','最近应用图标名称','距离米','运行时模式阶段阵营已验证'],station_rows)
        geo=[]
        for region in shared['regions']:
            xy=(np.array(region['world_xyz_ue_cm'])[:,:2]/100).tolist()
            if xy[0]!=xy[-1]:xy.append(xy[0])
            props={k:v for k,v in region.items() if k!='world_xyz_ue_cm'}
            geo.append(dict(type='Feature',properties=props,geometry=dict(type='Polygon',coordinates=[xy])))
        base.write(folder/'PC原生区域_UE局部米.geojson',dict(type='FeatureCollection',features=geo,
                   coordinate_system='Unreal local Cartesian XY metres; NOT geographic longitude/latitude'))
        lines=[f"# {cfg['name']}：PC原生数据与当前2D应用对比",'',
            '> 本节只讨论 PC 资源与 2D 应用内置 PC 默认配置。不是手游数据；没有读取用户浏览器／Electron 存档；不是在线对局实测。',
            '',f"来源版本：`1.101.37119.18.19`；基础共享关卡：`{shared['shared_level']}`。",
            f"普通攻防 MapID=`{cfg['attack_id']}`；指挥官 MapID=`{cfg['winner_id']}`。两者 `MapConfig.LevelFullPath` 指向同一关卡，但载具模板、分支和规则表各自选取。",
            '', '## 坐标与区域', '',
            f"原生世界中心（UE厘米）`{projection['center']}`；半范围 `{projection['extent']}`；每地图坐标单位 `{projection['meters_per_map_unit']:.9f}` 米。",
            f"世界→2D：`lng = {projection['lng']}`；`lat = {projection['lat']}`。",
            '坐标轴已用多组真实占领区顶点独立核对；不能仅根据 MiniMapSceneRotation 字段判断是否换轴。',
            '', f"共享静态关卡含 {len(shared['stages'])} 个 Sector、{len(shared['objectives'])} 个据点、{len(shared['regions'])} 个主区域（防线／攻方／守方／占领区）。"]
        if key=='ascent':
            lines+=['攀升 S1 存在陆地、海上两个攻方活动区，所以主区域计数为 23；应用每阶段只有一个 attack-base 区，不能把两个源区直接强配成一条。',
                    'S4 的 BackupSector 显式指向 S5。原生普通与指挥官载具表均只有四个阶段数组，而指挥官 BattleSectorTableExtra 列五个 Sector；应用普通4阶段、胜者5阶段属于不同层次口径，不能单凭共享关卡有S5就判定普通攻防缺一阶段。']
        for mode,d in data['modes'].items():
            lines += [f"### {mode_labels[mode]}", '',
                      f"应用：{d['current_application']['stages']} 阶段／{d['current_application']['objectives']} 据点／{d['current_application']['zones']} 区域。"]
            cap=[r for r in d['region_comparisons'] if r['kind']=='objective_capture']
            table(lines,['阶段／据点','源／应用点数','最大逐点误差m','边界距离m','说明'],[
                [r['stage']+' / '+str(r.get('source_label','')),str(r.get('source_vertices','—'))+' / '+str(r.get('application_vertices','—')),
                 f"{r['ordered_cyclic_pointwise_max_map_units']*projection['meters_per_map_unit']:.4f}" if r.get('ordered_cyclic_pointwise_max_map_units') is not None else '不同点数／无一对一',
                 f"{r['boundary_hausdorff_m']:.3f}" if r.get('boundary_hausdorff_m') is not None else '—',
                 '循环／反序逐点在1cm内' if r.get('equivalent_within_1cm') else
                 ('应用对应阶段没有此据点；不据此判定运行时缺失' if r.get('difference')=='No corresponding objective in application phase' else r.get('difference','存在几何差异，详见CSV与完整JSON'))]
                 for r in cap])
        lines += ['## 部署载具与刷新分支', '',
            '原生关联键是 SpawnerID，并且须结合生成器类型、阶段、阵营和 Hub.VehicleSpawners 引用；源文件中同名ID可重复，不能只用显示名称或单个ID强行配对。应用以自己的稳定 spawnUid 挂载部署菜单。',
            '下表标准生成器数是配置引用数，不是已验证的同时可部署上限；bIsSingleUse/MaxNumberForSingleUse 与应用 num 不等价。模板 VehicleCD/SelfVehicleCD 也不是本次已实测的最终倒计时。']
        table(lines,['模式','标准阶段引用','独立Camp规则组','应用结构化刷新','原生Standard/Camp数组'],[
            [mode_labels[mode],d['native_standard_phase_references'],d['native_unique_conditional_spawners'],d['current_application']['refresh_rules'],
             str(d['native_mode_table_phase_array_counts']['StandardSpawnerSectorData'])+' / '+str(d['native_mode_table_phase_array_counts']['CampSpawnerDataSectorData'])]
            for mode,d in data['modes'].items()])
        for mode,d in data['modes'].items():
            lines += [f"### {mode_labels[mode]}的原生Camp分支",'']
            table(lines,['源生成器','VehicleID／原表名称','条件字段','原生阶段数组引用'],[
                [r['spawner_id'],str(r['vehicle_id'])+' / '+r['vehicle_name'],condition_string(r['condition_map']),','.join(r['referenced_stage_ids'])]
                for r in d['source_conditional_vehicle_rules']])
            diffs=[r for r in d['vehicle_deployment_comparisons'] if not(r['physical_count_equals_app_num'] and r['template_cd_equals_app_cd'])]
            table(lines,['阶段／阵营／车型','原生生成器／应用num','模板CD／应用CD','范围说明'],[
                [r['stage']+' / '+r['side']+' / '+(','.join(r['source_vehicle_names']) or ','.join(r['app_vehicle_names'])),
                 str(r['source_physical_spawners'])+' / '+str(r['app_num_sum']),
                 str(r['source_template_cooldowns'])+' / '+str(r['app_cooldowns']),
                 '仅差异线索，生成器数不等于额度；分支可不同'] for r in diffs])
        lines += ['注意：应用攻防的 vehicleRefreshRules 为0不代表完全没有刷新信息，旧式阶段 attackVehicles/defenseVehicles 注记另存于完整JSON。']
        if key=='flashpoint':
            lines += ['临界点Camp条件Map为空，不可把这四个生成器臆造为四条兵力／时间刷新规则；同样不能仅因应用把某车型列入部署菜单就认定必然错误。']
        if key=='ascent':
            lines += ['攀升胜者当前12条结构化刷新为4条兵力条件＋8条开局冲锋舟；原生Camp有5条，其中阶段条件键3的ORV=100未见同类结构化应用规则。',
                      '原关卡另有8个普通AutoVehicleSpawner及8个GuideVehicle样条生成器，不是标准部署菜单；它们的默认RefreshCD=5不能直接解释为每5秒可重复领船。']
        if key=='stormeye':
            lines += ['风暴眼原生VehicleID=1101009解析为“山猫全地形车”，部分SpawnerID和表内旧文字仍带ship／冲锋艇。车型应同时保留数字ID、VehicleDataTable与VehicleClass交叉证据，不能看到ship就当作冲锋舟。',
                      '普通Camp多用ELeftVoteLessthanXPercent比例条件，胜者对应分支改为绝对值ELeftVoteLessthanX；不应把普通比例条件直接套成胜者兵力阈值。']
        lines += ['## 空中补给／维修与空投', '',
                  '空中载具补给维修点（BP_VehicleSupplyStation_Air）与空投支援、空投载具额度是不同概念。源Actor Z是绝对UE高度，不是离地高度。',
                  f"扫描同图已安装子关卡头 {data['air_service']['headers_checked']} 个；发现 Air 类记录 {len(data['air_service']['stations'])} 处。"]
        table(lines,['Actor／关卡','UE米坐标','投影lat/lng','与当前2D最近泛称补给图标距离m','范围'],[
            [r['actor']+' / '+r['source_package'],[round(x/100,4) for x in r['world_xyz_ue_cm']],
             [round(x,6) for x in r.get('projected_latlng',[])],
             round(r.get('application_nearest_props_by_mode',{}).get('winner-takes-all',{}).get('distance_m',-1),3),r['target_mode_scope']]
            for r in data['air_service']['stations']])
        if key=='ascent':lines += ['其中两处来自基础Iceland/InterActors关卡，可对应应用现有泛称“载具补给站”；另两处明确来自Iceland_HVTAirCombat，不能并入本次普通攻防／指挥官。']
        if key=='flashpoint':lines += ['扫描范围内未找到Air类摆放；这不是对所有在线运行时状态“绝不存在”的证明。地面／未分类补给站另有独立记录，未混称空中点。']
        if key=='stormeye':lines += ['两个Air类来自NavalBattle/GenericConfig/NavalBattle_VehicleStationAir.umap；与应用现有泛称补给图标最近仍相距约224／362米，当前2D未准确表示这两处空中点。该PC文件不能与手游Derail目录下同名文件混淆。']
        lines += ['两模式的空投载具限制表均分别保存Camp0/Camp1额度字段2及AirDropVehicle策略；这并不等于地图上有两个空中补给点。',
                  '所有共用关卡Air点的实时阶段／阵营／模式启用仍未做在线对局验证。',
                  '', '## 证据文件', '',
                  '- `pc-source-vs-current-2d.json`：两模式关联表、全区域差异与载具/空中点比较。',
                  '- `shared-gameplay.json`：原生阶段、据点、区域坐标、部署Hub、生成器与关联。',
                  '- `attack-defense-vehicle-rules.json`、`winner-takes-all-vehicle-rules.json`：完整原始规则及物理点候选。',
                  '- `PC载具完整规则与坐标.csv`、`PC部署点与生成器关联.csv`、`PC占领区与活动区差异.csv`、`PC空中载具补给点.csv`。',
                  '- `PC原生区域_UE局部米.geojson`：局部米坐标，不是地理经纬度，也不是可直接导入应用的模式配置文件。',
                  '', '未修改2D应用数据；未验证实际浏览器保存的用户覆盖、原生条件求值、倒计时重置或在线地图事件状态。']
        md=folder/(cfg['name']+'PC审计摘要.md');md.write_text('\n'.join(lines)+'\n',encoding='utf-8')
        for p in folder.iterdir():
            if p.is_file():
                evidence.append(dict(map=key,file=p.relative_to(ROOT).as_posix(),bytes=p.stat().st_size,
                                     sha256=hashlib.sha256(p.read_bytes()).hexdigest()))
        print('PC_NOTE_EVIDENCE_READY',key,'files',len(list(folder.iterdir())),flush=True)
    base.write(ROOT/'audit-evidence-manifest.json',dict(date='2026-11-12',maps=list(base.MAPS),
                superseded_map='brokentrack',application_modified=False,files=evidence,
                no_live_match_or_saved_user_store_validation=True))


if __name__=='__main__':main()
