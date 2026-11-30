"""Bounded PC source/gameplay audit for Iceland, Gibraltar and NavalBattle.

All outputs are isolated from model extraction and from the 2D application's
sources. Values are serialized configuration evidence, not live-match claims.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import sys

import numpy as np

from project_paths import PROJECT_ROOT,RESOURCES
import extract_pc_trench as extraction
from read_plain_unreal_packages import read_package,read_properties
from recover_pc_commander_config import PcTableDecoder
from pc_unreal_values import Values
from inspect_cracked_detail import component_matrix

ROOT=RESOURCES/'pc-1.101.37119.18/map-audits-20261112/pc'
NAMED=RESOURCES/'pc-1.101.37119.18/named-commander-resources'
NEW_INDEX=RESOURCES/'pc-1.101.37119.18/map-index-extension-20261112/indexes'
MAPS={
 'ascent':dict(name='攀升',world='Iceland',attack_id=54,winner_id=601,info='MapInfoConfig_IceLand'),
 'flashpoint':dict(name='临界点',world='Gibraltar',attack_id=75,winner_id=603,info='MapInfoConfig_Gibraltar_Breakthrough'),
 'stormeye':dict(name='风暴眼',world='NavalBattle',attack_id=302,winner_id=608,info='MapInfoNavalBattle_Breakthrough'),
}
extraction.OUT=ROOT


def write(path,value):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')


def assets():
    result=extraction.Assets()
    result.files+=sorted(NEW_INDEX.glob('*.json.gz'))
    assert len(result.files)==242,len(result.files)
    return result


def decode(header,body,source):
    a,b=header.read_bytes(),body.read_bytes();p,fname,resolve=read_package(a)
    expected=max(e['serial_offset']+e['serial_size'] for e in p['exports'])-len(a)+4
    assert len(b)==expected and b.endswith(bytes.fromhex('c1832a9e'))
    decoder=PcTableDecoder(p,b,fname,resolve);fallback=Values(b,fname,resolve);failures=[]
    for index,e in enumerate(p['exports'],1):
        start=e['serial_offset']-len(a);tags,end=read_properties(b,start,start+e['serial_size'],fname,resolve)
        e.update(object_path=resolve(index),properties=tags,native_offset=end,values={})
        for tag in tags:
            try:e['values'][tag['name']]=decoder.value(tag,0)
            except Exception as error:
                result=fallback.value(tag)
                e['values'][tag['name']]=result
                if isinstance(result,dict) and 'unparsed' in result:
                    failures.append(dict(export=index,name=e['name'],field=tag['name'],error=str(error),fallback=result))
    p.update(source=source,header_sha256=hashlib.sha256(a).hexdigest(),payload_sha256=hashlib.sha256(b).hexdigest(),
             property_failures=failures,unknown_fields={str(k):v for k,v in decoder.unknown.items()})
    return p


def collect():
    ROOT.mkdir(parents=True,exist_ok=True);a=assets();wanted=[]
    for cfg in MAPS.values():
        base='../../../DeltaForce/Content/Maps/'+cfg['world']+'_Breakthrough/'+cfg['world']+'_Breakthrough'
        wanted.extend(base+ext for ext in ('.umap','.uexp'))
        info='../../../DeltaForce/Content/BluePrints/Map/MapInfoConfig/'+cfg['info']
        wanted.extend(info+ext for ext in ('.uasset','.uexp'))
    a.lookup(wanted=wanted);entries=list(a.entries.values())
    a.extract_entries(entries,'three PC map gameplay levels and map-info assets')
    missing=[p for p in wanted if p.casefold() not in a.entries]
    write(ROOT/'missing-requested-assets.json',missing)
    for cfg in MAPS.values():
        for stem,suffix in ((cfg['world']+'_Breakthrough','.umap'),(cfg['info'],'.uasset')):
            matches=[e for e in entries if Path(e['path']).name==stem+suffix]
            if len(matches)!=1:continue
            entry=matches[0];head=a.extract(entry);body=a.entries[(entry['path'][:-len(suffix)]+'.uexp').casefold()]
            source=dict(a.manifest[entry['path'].casefold()]);source['export_sha256']=a.manifest[body['path'].casefold()]['sha256']
            p=decode(head,a.extract(body),source)
            write(ROOT/'decoded-packages'/(stem+'.json'),p)
            print('PC_GAMEPLAY_PACKAGE',stem,len(p['exports']),'failures',len(p['property_failures']),flush=True)
    a.checkpoint()


def text(value):
    if isinstance(value,dict):return value.get('text',value.get('key',str(value)))
    return value


def gameplay(map_id,cfg):
    path=ROOT/'decoded-packages'/(cfg['world']+'_Breakthrough.json')
    if not path.exists():return dict(available=False,reason='main gameplay package unavailable')
    p=json.loads(path.read_text('utf-8'));by_path={e['object_path']:i for i,e in enumerate(p['exports'],1)}
    def idx(ref):
        if ref in by_path:return by_path[ref]
        if isinstance(ref,str) and ':' in ref:
            left,right=ref.split(':',1);key=left.rsplit('.',1)[-1]+'.'+right
            if key in by_path:return by_path[key]
        raise ValueError('Missing local actor reference: '+str(ref))
    def value(i):return p['exports'][i-1]['values']
    def point(i):
        root=value(i).get('RootComponent');component=idx(root) if root else i
        return component_matrix(p,component)[:3,3].tolist()
    regions=[];failures=[];stages=[];objectives=[];spawners=[];hubs=[];supplies=[];spawn_areas=[];auto_vehicles=[]
    def region(owner,field,kind,sector,label):
        try:
            ref=value(owner).get(field)
            if not isinstance(ref,str):raise ValueError('No serialized region field '+field)
            index=idx(ref);e=p['exports'][index-1];v=e['values'];curves=v.get('SplineCurves',{})
            points=curves.get('Position',{}).get('Points',[])
            modes=sorted({t.get('InterpMode') for t in points})
            local=np.array([t['OutVal'] for t in points],float);matrix=component_matrix(p,index)
            transformed=local@matrix[:3,:3].T+matrix[:3,3] if len(local) else np.empty((0,3))
            cached=v.get('WorldSplinePoint');world=np.asarray(cached,float) if isinstance(cached,list) else transformed
            error=float(np.max(np.abs(world-transformed))) if world.shape==transformed.shape and len(world) else None
            if not len(world):raise ValueError('No readable region vertices')
            result=dict(sector_id=sector,kind=kind,label=label,actor=p['exports'][owner-1]['name'],actor_export=owner,
                component_export=index,component_path=ref,world_xyz_ue_cm=world.tolist(),point_count=len(world),
                interpolation_modes=modes,nonlinear_boundary_requires_sampling=modes!=['CIM_Linear'],
                source='serialized_WorldSplinePoint' if cached is not None else 'source_spline_and_component_matrix',
                cached_transform_max_difference_cm=error)
            regions.append(result);return result
        except Exception as error:
            failures.append(dict(owner=owner,field=field,kind=kind,sector=sector,error=str(error)));return None
    for i,e in enumerate(p['exports'],1):
        v=e['values'];cls=e['class']
        if cls.endswith('BP_BattleSector_C'):
            sector=str(v['SectorID']);label=text(v.get('SectorName'));row=dict(sector_id=sector,label=label,actor=e['name'],values=v,objectives=[])
            region(i,'SectorSplineAreaComponent','sector_activity',sector,label)
            for camp_ref in v.get('CampSectors',[]):
                camp=idx(camp_ref);owner=value(camp).get('OwnerCamp')
                region(camp,'SectorSplineAreaComponent','attack_activity' if owner==0 else 'defense_activity',sector,label)
            for ref in v.get('SectorAnchors',[]):
                anchor=idx(ref);av=value(anchor);name=av.get('NameInIcon',e['name'])
                reg=region(anchor,'SectorSplineAreaComponent','objective_capture',sector,name)
                try:position=point(idx(av['CenterActor'])) if av.get('CenterActor') else point(anchor)
                except Exception:position=None
                objectives.append(dict(sector_id=sector,icon=name,name=text(av.get('Name')),actor=p['exports'][anchor-1]['name'],
                    world_xyz_ue_cm=position,values=av,capture_component=reg['component_path'] if reg else None))
                row['objectives'].append(name)
            stages.append(row)
        if 'SpawnerID' in v:
            try:position=point(i)
            except Exception:position=None
            spawners.append(dict(actor=e['name'],actor_export=i,class_name=cls,spawner_id=v['SpawnerID'],
                                 world_xyz_ue_cm=position,values=v))
        if 'AutoVehicleSpawner' in cls:
            try:position=point(i)
            except Exception:position=None
            auto_vehicles.append(dict(actor=e['name'],actor_export=i,class_name=cls,world_xyz_ue_cm=position,values=v,
                                     mode_and_runtime_activation_not_verified=True))
        if cls.endswith('BP_SpawnAreaHub_C'):
            try:position=point(i)
            except Exception:position=None
            hubs.append(dict(actor=e['name'],actor_export=i,world_xyz_ue_cm=position,values=v))
        if any(s in cls for s in ('VehicleSupplyStation_Air','VehicleService','AirSupply','AirDrop')):
            try:position=point(i)
            except Exception:position=None
            supplies.append(dict(actor=e['name'],actor_export=i,class_name=cls,world_xyz_ue_cm=position,values=v,
                                 runtime_stage_or_camp_activation_verified=False))
        if 'SpawnArea' in cls and not cls.endswith('BP_SpawnAreaHub_C'):
            try:position=point(i)
            except Exception:position=None
            spawn_areas.append(dict(actor=e['name'],actor_export=i,class_name=cls,world_xyz_ue_cm=position,values=v))
    links=[]
    for stage in stages:
        for cref in stage['values'].get('CampSectors',[]):
            camp=value(idx(cref))
            for href in camp.get('SpawnAreaHubs',[]):
                hi=idx(href);hub=value(hi)
                for sref in hub.get('VehicleSpawners',[]):
                    si=idx(sref);sv=value(si)
                    links.append(dict(sector_id=stage['sector_id'],camp=camp.get('OwnerCamp'),hub_actor=p['exports'][hi-1]['name'],
                                      hub_world_xyz_ue_cm=point(hi),hub_name={k:text(v) for k,v in hub.items() if 'Name' in k},
                                      spawner_id=sv.get('SpawnerID'),spawner_actor=p['exports'][si-1]['name'],
                                      spawner_class=p['exports'][si-1]['class'],spawner_world_xyz_ue_cm=point(si)))
    result=dict(available=True,map=cfg['name'],map_key=map_id,source=p['source'],shared_level=cfg['world']+'_Breakthrough',
                stages=stages,objectives=objectives,regions=regions,vehicle_spawners=spawners,deployment_hubs=hubs,
                deployment_links=links,spawn_areas=spawn_areas,air_service_or_airdrop_actors_in_main_level=supplies,
                automatic_or_guide_vehicle_generators=auto_vehicles,
                geometry_failures=failures,package_property_failures=p['property_failures'],
                geometry_scope='serialized_baseline_shared_level_not_live_server_state')
    write(ROOT/map_id/'shared-gameplay.json',result)
    print('SHARED_MAP',map_id,'stages',len(stages),'objectives',len(objectives),'regions',len(regions),'failures',len(failures),flush=True)
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--stage',choices=('collect','analyze'),required=True)
    args=parser.parse_args()
    if args.stage=='collect':collect()
    else:
        for key,cfg in MAPS.items():gameplay(key,cfg)


if __name__=='__main__':main()
