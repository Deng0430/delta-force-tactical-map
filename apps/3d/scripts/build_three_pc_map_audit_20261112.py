"""Join PC mode tables, physical actors and current 2D built-in profiles."""
import argparse
import collections
import copy
import gzip
import hashlib
import json
from pathlib import Path
import re

import numpy as np
from shapely.geometry import Polygon,LineString

import audit_three_pc_maps_20261112 as base
from inspect_cracked_detail import component_matrix
from read_plain_unreal_packages import read_package

ROOT,NAMED,MAPS=base.ROOT,base.NAMED,base.MAPS


def air():
    a=base.assets();chosen={};totals=collections.Counter()
    for index_file in a.files:
        with gzip.open(index_file,'rt',encoding='utf-8') as handle:index=json.load(handle)
        found=[]
        for entry in index['matches']:
            path=entry['path'];low=path.lower()
            if not path.endswith('.umap'):continue
            for key,cfg in MAPS.items():
                world=cfg['world'].lower()
                relative=low.split('/content/maps/',1)[-1].split('/')
                if (relative[0].startswith(world) or
                    (relative[0] in ('buildmaps','buildmaps_hd') and len(relative)>1 and relative[1].startswith(world))):
                    found.append((key,entry));break
        if found:
            stat=(base.extraction.GAME/index['pak']).stat()
            assert stat.st_size==index['pak_bytes'] and stat.st_mtime_ns==index['source_mtime_ns']
            a.paks[index['pak']]={k:v for k,v in index.items() if k!='matches'}
            for key,e in found:
                identity=e['path'].casefold();prior=chosen.get(identity)
                if prior is None or base.extraction.priority(index['pak'])>base.extraction.priority(prior[1]['pak']):
                    value=dict(e,pak=index['pak']);chosen[identity]=(key,value);a.entries[identity]=value
    results={key:dict(headers_checked=0,matching_packages=[],stations=[],other_ground_or_unspecified_stations=[],other_airdrop_actors=[],failures=[]) for key in MAPS}
    for number,(key,entry) in enumerate(chosen.values(),1):
        header=a.extract(entry);data=header.read_bytes();results[key]['headers_checked']+=1
        if b'SupplyStation' not in data and b'AirSupply' not in data and b'AirDrop' not in data:
            continue
        virtual=entry['path'][:-5]+'.uexp';a.lookup(wanted=[virtual]);body=a.entries.get(virtual.casefold())
        if not body:
            results[key]['failures'].append(dict(package=entry['path'],error='matching header has no installed body'));continue
        p=base.decode(header,a.extract(body),dict(a.manifest[entry['path'].casefold()]))
        results[key]['matching_packages'].append(entry['path'])
        for i,e in enumerate(p['exports'],1):
            cls=e['class'];v=e['values']
            if not any(s in cls for s in ('SupplyStation','AirSupply','AirDrop')):continue
            by_path={x['object_path']:j for j,x in enumerate(p['exports'],1)}
            ref=v.get('RootComponent');j=by_path.get(ref,i)
            try:position=component_matrix(p,j)[:3,3].tolist()
            except Exception:position=None
            item=dict(actor=e['name'],class_name=cls,source_package=entry['path'],
                source_header_sha256=p['header_sha256'],world_xyz_ue_cm=position,properties=v,
                category='air_vehicle_repair_resupply_station' if 'VehicleSupplyStation_Air' in cls else 'airdrop_or_other_air_service',
                runtime_camp_and_stage_activation_verified=False)
            if 'VehicleSupplyStation_Air' in cls:results[key]['stations'].append(item)
            elif 'SupplyStation' in cls:
                item['category']='ground_or_unspecified_vehicle_station';results[key]['other_ground_or_unspecified_stations'].append(item)
            else:results[key]['other_airdrop_actors'].append(item)
        if number%100==0:a.checkpoint()
    a.checkpoint()
    template_path=base.RESOURCES/'pc-1.101.37119.18/air-vehicle-service-audit/BP_VehicleSupplyStation_Air.json'
    template=json.loads(template_path.read_text('utf-8')) if template_path.exists() else None
    defaults=next((e['values'] for e in template['exports'] if e['name']=='Default__BP_VehicleSupplyStation_Air_C'),{}) if template else {}
    for key,row in results.items():
        row.update(source='PC installed level headers and matching actor payloads',
                   zero_matches_means_no_actor_in_scanned_installed_levels_not_global_absence=True,
                   blueprint_defaults=defaults,blueprint_source=template.get('source') if template else None,
                   airdrop_support_not_same_as_air_vehicle_service=True)
        base.write(ROOT/key/'air-service-audit.json',row)
        print('PC_AIR_SERVICES',key,row['headers_checked'],'headers',len(row['stations']),'actors',flush=True)


ICON={1101001:'m1a4zztk',1101002:'aakfc',1101003:'g1bzc',1101004:'lstjp',1101005:'qxtk',1101006:'sxzjc',
      1102001:'orvtjc',1103007:'atvqdxc',1103012:'losvjpc',1201001:'cfz',1201003:'ucb9597',
      1301002:'tjzsj',1301005:'xnzsj',1301006:'ymfg',1301007:'f45azdj',1301008:'ymfg'}


def tables():
    source=NAMED/'decoded-tables.json';rows=json.loads(source.read_text('utf-8'))
    return {Path(t['path']).stem:t for t in rows}


def select(table,field,value):
    matches=[r for r in table['rows'] if str(r.get(field))==str(value)]
    if len(matches)!=1:raise ValueError((table['path'],field,value,len(matches)))
    return matches[0]


def projection(key,cfg):
    p=ROOT/'decoded-packages'/(cfg['info']+'.json')
    if not p.exists():return None
    package=json.loads(p.read_text('utf-8'));v=package['exports'][0]['values']
    rotated=key!='stormeye'
    return dict(source=package['source'],center=v['WorldCenter'],extent=v['WorldExtent'],rotation_degrees=90 if rotated else 0,
                rotation_basis='Independent original capture-region vertices vs current application, not MiniMapSceneRotation alone',
                lng='(centerY+extentY-Y)*256/(2*extentY)' if rotated else '(X-centerX+extentX)*256/(2*extentX)',
                lat='-(X-centerX+extentX)*256/(2*extentX)' if rotated else '-(Y-centerY+extentY)*256/(2*extentY)',
                meters_per_map_unit=2*v['WorldExtent'][0]/100/256)


def project(world,proj):
    p=np.asarray(world,float);cx,cy=proj['center'][:2];ex,ey=proj['extent'][:2]
    if proj['rotation_degrees']==90:return np.c_[-(p[:,0]-cx+ex)*256/(2*ex),(cy+ey-p[:,1])*256/(2*ey)]
    return np.c_[-(p[:,1]-cy+ey)*256/(2*ey),(p[:,0]-cx+ex)*256/(2*ex)]


def metric(source,app,proj):
    pc=project(source,proj);tool=np.asarray(app,float)
    def unclosed(a):return a[:-1] if len(a)>1 and np.allclose(a[0],a[-1],atol=1e-9,rtol=0) else a
    pc,tool=unclosed(pc),unclosed(tool);best=None
    if len(pc)==len(tool):
        options=[]
        for t in (tool,tool[::-1]):
            for offset in range(len(t)):
                distance=np.linalg.norm(pc-np.roll(t,offset,axis=0),axis=1)
                options.append((float(np.mean(distance)),float(np.max(distance))))
        best=min(options)
    pl,tl=LineString(np.r_[pc,pc[:1]]),LineString(np.r_[tool,tool[:1]])
    ppoly,tpoly=Polygon(pc),Polygon(tool)
    haus=float(pl.hausdorff_distance(tl));area_diff=float(ppoly.symmetric_difference(tpoly).area) if ppoly.is_valid and tpoly.is_valid else None
    return dict(source_vertices=len(pc),application_vertices=len(tool),
                ordered_cyclic_pointwise_mean_map_units=best[0] if best else None,
                ordered_cyclic_pointwise_max_map_units=best[1] if best else None,
                boundary_hausdorff_map_units=haus,boundary_hausdorff_m=haus*proj['meters_per_map_unit'],
                source_polygon_valid=ppoly.is_valid,application_polygon_valid=tpoly.is_valid,
                symmetric_difference_m2=area_diff*proj['meters_per_map_unit']**2 if area_diff is not None else None,
                source_projected_latlng=pc.tolist(),application_latlng=tool.tolist(),
                equivalent_within_1cm=bool(best and best[1]*proj['meters_per_map_unit']<.01))


def vehicle_rules(cfg,shared,all_tables,map_id):
    spawner_table=select(all_tables['BreakthroughVehicleSpawnerTable'],'MapID',map_id)
    template_rows={r['Template']:r for r in all_tables['VehicleSpawnerCommonInfoOfTemplateTable']['rows']}
    vehicles={r['VehicleId']:r for r in all_tables['VehicleDataTable']['rows']}
    sector_ids=[s['sector_id'] for s in shared['stages']]
    records=[];unbound=[]
    for branch,template_field,field in (('standard','StandardTemplate','StandardSpawnerSectorData'),
                                       ('activity','ActivityTemplate','ActivitySpawnerSectorData'),
                                       ('camp','CampTemplate','CampSpawnerDataSectorData')):
        for stage_index,stage in enumerate(spawner_table[field]):
            for camp in stage['SpawnersOfCamp']:
                for vehicle in camp['value']['SpawnersOfVehicle']:
                    vid=vehicle['key'];data=vehicle['value'];template=template_rows.get(spawner_table[template_field])
                    common=[r['value'] for r in template.get('CommonInfoOfVehicles',[]) if r['key']==vid] if template else []
                    for spawner in data['SpawnersData']:
                        all_candidates=[x for x in shared['vehicle_spawners'] if x['spawner_id']==spawner['SpawnerID']]
                        target_sector=sector_ids[stage_index] if stage_index<len(sector_ids) else None
                        links=[link for link in shared['deployment_links'] if link['sector_id']==target_sector
                               and link['camp']==camp['key'] and link['spawner_id']==spawner['SpawnerID']]
                        actor_names={link['spawner_actor'] for link in links}
                        candidates=[x for x in all_candidates if x['actor'] in actor_names] if actor_names else all_candidates
                        if not actor_names:
                            by_kind=[x for x in candidates if (('CampVehicleSpawner' in x['class_name'])==(branch=='camp'))]
                            if by_kind:candidates=by_kind
                        effective=spawner['SelfInfo'] if spawner['bIsUseSelfGovernedInfo'] else (common[0] if len(common)==1 else None)
                        row=dict(branch=branch,phase_array_index=stage_index,sector_id=sector_ids[stage_index] if stage_index<len(sector_ids) else None,
                            stage_id='S'+str(stage_index+1),camp=camp['key'],side='attack' if camp['key']==0 else 'defense',
                            vehicle_id=vid,vehicle_name=vehicles.get(vid,{}).get('GMDisplayName',data['VehicleName']),
                            vehicle_class=vehicles.get(vid,{}).get('VehicleClass'),
                            table_vehicle_name=data['VehicleName'],application_icon=ICON.get(vid),spawner_id=spawner['SpawnerID'],
                            single_use=data['bIsSingleUse'],single_use_limit=data['MaxNumberForSingleUse'],
                            condition_map=spawner['SpawnerActiveConditionInfoMap'],dynamically_balanced=spawner['bIsDynamicallyBalancedVehicle'],
                            template_id=spawner_table[template_field],effective_serialized_template_or_self_info=effective,
                            self_governed_info_enabled=spawner['bIsUseSelfGovernedInfo'],physical_actor_match_count=len(candidates),
                            link_resolution='explicit phase/camp/hub VehicleSpawners reference' if actor_names else 'global named SpawnerID plus available generator kind',
                            explicit_hub_links=links,
                            is_empty_placeholder_spawner_id=spawner['SpawnerID']=='None',
                            physical_actors=[dict(actor=a['actor'],class_name=a['class_name'],world_xyz_ue_cm=a['world_xyz_ue_cm'],
                                serialized_actor_vehicle_id=a['values'].get('VehicleID')) for a in candidates],
                            source_table_row=spawner_table['row_name'],runtime_activation_and_cooldown_not_verified=True)
                        records.append(row)
                        if len(candidates)!=1:unbound.append(row)
    return dict(map_id=map_id,table_row=spawner_table,records=records,ambiguous_or_missing_actor_links=unbound,
                physical_spawner_count_is_not_necessarily_simultaneous_vehicle_quota=True,
                repeated_phase_array_membership_does_not_prove_repeat_refresh=True)


def app_vehicle_comparison(cfg,mode,app,source):
    native=collections.Counter();details={}
    for row in source['records']:
        if row['branch']!='standard':continue
        key=(row['stage_id'],row['side'],row['application_icon'] or 'vehicle-id-'+str(row['vehicle_id']))
        native[key]+=1;details.setdefault(key,[]).append(row)
    application=collections.Counter();app_details={}
    for stage,deploy in app['official']['deploy'].items():
        for side,entries in deploy.items():
            for entry in entries:
                key=(stage,side,entry['icon']);application[key]+=entry.get('num',1);app_details.setdefault(key,[]).append(entry)
    out=[]
    for key in sorted(set(native)|set(application)):
        sr=details.get(key,[]);ar=app_details.get(key,[])
        cds=sorted(set(x['effective_serialized_template_or_self_info']['VehicleCD'] for x in sr if x['effective_serialized_template_or_self_info']))
        acds=sorted(set(x.get('cd') for x in ar))
        out.append(dict(stage=key[0],side=key[1],icon=key[2],source_vehicle_names=sorted({x['vehicle_name'] for x in sr}),
            app_vehicle_names=sorted({x['name'] for x in ar}),source_physical_spawners=native[key],app_num_sum=application[key],
            source_template_cooldowns=cds,app_cooldowns=acds,
            physical_count_equals_app_num=native[key]==application[key],template_cd_equals_app_cd=cds==acds,
            source_single_use_values=sorted({x['single_use'] for x in sr}),
            note='Source counts are physical generators, not a verified simultaneous quota; template CD is serialized, not live cooldown.'))
    return out


def audit():
    all_tables=tables();app=json.loads((ROOT/'app-pc-current-defaults.json').read_text('utf-8'))['maps']
    for key,cfg in MAPS.items():
        shared=json.loads((ROOT/key/'shared-gameplay.json').read_text('utf-8'));proj=projection(key,cfg)
        source_main=json.loads((ROOT/'decoded-packages'/(cfg['world']+'_Breakthrough.json')).read_text('utf-8'))
        source_settings=[e['values'] for e in source_main['exports'] if 'WorldSettings' in e['class']]
        result=dict(map=cfg['name'],map_key=key,source_platform='PC',resource_version='1.101.37119.18.19',
                    level=shared['shared_level'],geometry_scope=shared['geometry_scope'],projection=proj,
                    source_world_settings=source_settings,package_property_failures=shared['package_property_failures'],modes={})
        for mode,mid in (('attack-defense',cfg['attack_id']),('winner-takes-all',cfg['winner_id'])):
            current=app[key][mode];bindings={}
            for name,field,id_value in (('MapConfig','MapID',mid),('BreakthroughRebornConfigTable','MapID',mid),
                                       ('BreakthroughVehicleSpawnerTable','MapID',mid),('BreakthroughAirDropVehicleLimitTable','MapID',mid)):
                bindings[name]=select(all_tables[name],field,id_value)
            if mode=='winner-takes-all':
                bindings['BreakthroughTableExtra']=select(all_tables['BreakthroughTableExtra'],'MapID',mid)
                bindings['BattleSectorTableExtra']=select(all_tables['BattleSectorTableExtra'],'MapID',mid)
            bindings['BreakthroughTable']=select(all_tables['BreakthroughTable'],'MapID',bindings['BreakthroughRebornConfigTable']['InGameMapID'])
            bindings['DamageEventTable']=[r for r in all_tables['DamageEventTable']['rows'] if r['MapId']==mid]
            rules=vehicle_rules(cfg,shared,all_tables,mid)
            base.write(ROOT/key/(mode+'-vehicle-rules.json'),rules)
            comparisons=[];zone_by_uid={z['uid']:z for z in current['config']['zones']}
            for i,stage in enumerate(shared['stages']):
                stage_id='S'+str(i+1);objectives=[p for p in current['config']['objectives'] if p['stageId']==stage_id]
                captures=[r for r in shared['regions'] if r['sector_id']==stage['sector_id'] and r['kind']=='objective_capture']
                for j,region in enumerate(captures):
                    objective=objectives[j] if j<len(objectives) else None
                    zone=zone_by_uid.get(objective.get('captureZoneUid')) if objective else None
                    row=dict(stage=stage_id,sector_id=stage['sector_id'],kind='objective_capture',source_label=region['label'],
                        source_actor=region['actor'],application_objective_name=objective['name'] if objective else None)
                    if zone and proj:row.update(metric(region['world_xyz_ue_cm'],zone['points'],proj))
                    elif not objective:row['difference']='No corresponding objective in application phase'
                    else:row['difference']='Native PC projection not recovered; metric mismatch not asserted'
                    comparisons.append(row)
                for kind,role in (('sector_activity','frontline'),('attack_activity','attack-base'),('defense_activity','defense-base')):
                    regions=[r for r in shared['regions'] if r['sector_id']==stage['sector_id'] and r['kind']==kind]
                    zones=[z for z in current['config']['zones'] if z['stageId']==stage_id and z['role']==role]
                    for region in regions:
                        row=dict(stage=stage_id,sector_id=stage['sector_id'],kind=kind,source_actor=region['actor'],
                                 source_component=region['component_path'],source_region_count_for_role=len(regions),application_zone_count_for_role=len(zones))
                        if len(zones)==1 and proj:row.update(metric(region['world_xyz_ue_cm'],zones[0]['points'],proj))
                        elif not zones:row['difference']='No corresponding activity zone in application phase'
                        else:row['difference']='Projection or one-to-one region association unavailable'
                        comparisons.append(row)
            deploy=app_vehicle_comparison(cfg,mode,current,rules)
            refresh_native=[r for r in rules['records'] if r['branch']=='camp']
            unique=collections.OrderedDict()
            for r in refresh_native:
                token=(r['camp'],r['vehicle_id'],r['spawner_id'],json.dumps(r['condition_map'],sort_keys=True))
                if token not in unique:unique[token]=dict(r,referenced_stage_ids=[r['stage_id']])
                else:unique[token]['referenced_stage_ids'].append(r['stage_id'])
            refresh_compare=[]
            for r in unique.values():
                matching=[a for a in current['config']['vehicleRefreshRules'] if a['vehicle']['icon']==r['application_icon'] and a['side']==r['side']]
                refresh_compare.append(dict(source_rule=r,application_candidate_rules=matching,
                    numeric_condition_semantics_not_assumed=True))
            mode_result=dict(map_id=mid,mode_binding_tables=bindings,
                current_application=dict(stages=len(current['official']['stages']),objectives=len(current['config']['objectives']),
                    zones=len(current['config']['zones']),spawns=len(current['config']['spawns']),refresh_rules=len(current['config']['vehicleRefreshRules'])),
                native_shared_geometry=dict(sectors=len(shared['stages']),objectives=len(shared['objectives']),regions=len(shared['regions'])),
                native_mode_table_phase_array_counts={field:len(bindings['BreakthroughVehicleSpawnerTable'][field])
                    for field in ('StandardSpawnerSectorData','ActivitySpawnerSectorData','CampSpawnerDataSectorData')},
                region_comparisons=comparisons,vehicle_deployment_comparisons=deploy,
                native_standard_phase_references=sum(r['branch']=='standard' for r in rules['records']),
                native_camp_phase_references=len(refresh_native),native_unique_conditional_spawners=len(unique),
                refresh_rule_comparisons=refresh_compare,
                source_conditional_vehicle_rules=list(unique.values()),
                source_automatic_and_guide_vehicle_generators=shared.get('automatic_or_guide_vehicle_generators',[]),
                application_legacy_refresh_annotations=[dict(stage=s['id'],attack=s.get('attackVehicles',[]),defense=s.get('defenseVehicles',[]))
                                                        for s in current['official']['stages']],
                air_service_or_airdrop_application_props=[p for p in current['config']['props'] if any(t in p['name'] for t in ('补给','维修','修理','空投','空中'))],
                air_drop_vehicle_limit_is_not_air_vehicle_resupply_point=True,
                source_to_application_spawn_binding='Native uses SpawnerID plus generator type/phase/camp/hub refs; application uses its own stable spawnUid; names alone are not unique native IDs',
                source_mode_geometry_same_shared_level=True,
                runtime_mode_specific_geometry_changes_verified=False,
                saved_browser_or_desktop_user_overrides_audited=False)
            result['modes'][mode]=mode_result
        air_file=ROOT/key/'air-service-audit.json'
        if air_file.exists():
            result['air_service']=json.loads(air_file.read_text('utf-8'))
            for station in result['air_service']['stations']:
                station['target_mode_scope']='other_special_mode_only_or_runtime_unverified' if '_HVTAirCombat/' in station['source_package'] else 'shared_base_map_placement; per-mode activation unverified'
                if proj and station['world_xyz_ue_cm']:
                    point=project([station['world_xyz_ue_cm']],proj)[0];station['projected_latlng']=point.tolist()
                    station['application_nearest_props_by_mode']={}
                    for mode,current in app[key].items():
                        choices=[p for p in current['config']['props'] if '补给' in p['name'] or '维修' in p['name']]
                        ranked=sorted((float(np.linalg.norm(point-[p['lat'],p['lng']])),p) for p in choices)
                        if ranked:
                            distance,prop=ranked[0];station['application_nearest_props_by_mode'][mode]=dict(
                                uid=prop['uid'],name=prop['name'],lat=prop['lat'],lng=prop['lng'],distance_m=distance*proj['meters_per_map_unit'])
        base.write(ROOT/key/'pc-source-vs-current-2d.json',result)
        print('PC_MAP_AUDIT_DONE',key,[(mode,d['native_standard_phase_references'],d['native_unique_conditional_spawners']) for mode,d in result['modes'].items()],flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--stage',choices=('air','audit'),required=True)
    args=p.parse_args()
    if args.stage=='air':air()
    else:audit()
