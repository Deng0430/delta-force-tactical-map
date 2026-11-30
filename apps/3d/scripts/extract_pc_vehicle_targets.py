"""Extract bounded named PC vehicle assets and their client game parameters.

Reuses the established offline reader. Writes only to a new isolated folder,
never to the game installation, map outputs, or the map-tools application.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import re

sys.dont_write_bytecode=True
import extract_pc_trench as extraction
from pc_vehicle_game_values import GameValues
from read_plain_unreal_packages import read_package,read_properties
from project_paths import RESOURCES

ROOT=RESOURCES/'pc-1.101.37119.18/vehicles-and-game-ballistics'
extraction.OUT=ROOT


def decode(header,manifest):
    info=manifest[header['path'][:-7].casefold()+'.uexp']
    a=(ROOT/header['file']).read_bytes();b=(ROOT/info['file']).read_bytes()
    if hashlib.sha256(a).hexdigest()!=header['sha256'] or hashlib.sha256(b).hexdigest()!=info['sha256']:
        raise ValueError('Extracted package hash changed')
    package,fname,resolve=read_package(a);values=GameValues(b,fname,resolve)
    expected=max(e['serial_offset']+e['serial_size'] for e in package['exports'])-len(a)+4
    if len(b)!=expected or not b.endswith(b'\xc1\x83\x2a\x9e'):
        raise ValueError('Named header/export pair disagrees')
    for index,export in enumerate(package['exports'],1):
        start=export['serial_offset']-len(a)
        props,stop=read_properties(b,start,start+export['serial_size'],fname,resolve)
        export.update(properties=props,values={p['name']:values.value(p) for p in props},
                      native_offset=stop,object_path=resolve(index))
    package.update(asset=header['path'],header_file=header['file'],export_file=info['file'])
    return package


def main(stage):
    ROOT.mkdir(exist_ok=True);assets=extraction.Assets()
    if stage=='seed':
        prefixes=[
            '/Game/Models/Vehicles/TankM1/Appearance_Base',
            '/Game/Models/Vehicles/LAV25/Appearance_Base',
            '/Game/BluePrints/Vehicles/Tank/BP_Tank_HD',
            '/Game/BluePrints/Vehicles/LAV25/Appearance_Base/BP_LAV25_HD',
            '/Game/R13N/Common/PC/DataTables/Vehicle/VehicleWeaponTable',
            '/Game/R13N/Common/PC/DataTables/Vehicle/VehicleTable',
        ]
        # One directory-cache pass for all seeds, avoiding per-file full scans.
        catalog=json.loads((ROOT/'asset-catalog.json').read_text(encoding='utf-8'))['entries']
        wanted=[e['path'] for e in catalog if any(e['path'].startswith(extraction.source_path(p)) for p in prefixes)]
        assets.lookup(wanted=wanted)
        assets.extract_entries(list(assets.entries.values()),'PC tank/IFV base and client parameters')
    elif stage=='deps':
        known=json.loads((ROOT/'decoded-packages.json').read_text('utf-8'))['packages']
        refs={item['path'].split('.')[0] for p in known if '/BluePrints/Vehicles/' in p['asset']
              for item in p['imports'] if item['class'] in ('StaticMesh','SkeletalMesh','SkeletalMeshSocket')
              and item['path'].startswith('/Game/Models/Vehicles/')}
        assets.extract_entries(assets.package_files(refs),'referenced vehicle render components')
    elif stage=='gameplay':
        catalog=json.loads((ROOT/'asset-catalog.json').read_text(encoding='utf-8'))['entries']
        wanted=[e['path'] for e in catalog if
                (re.search(r'GuidedCruiseMissile|SubMissile|CruiseMissile|CruiseMissileSpeed',e['path'],re.I) and
                 re.search(r'/(BluePrints|LuaSource)/',e['path']) and '/Effects/' not in e['path']) or
                re.search(r'/(VehicleWeaponTable|VehicleTable|WeaponBulletTable|WeaponBulletGroupData)\.(uasset|uexp)$',e['path'])]
        assets.lookup(wanted=wanted)
        assets.extract_entries(list(assets.entries.values()),'Uluru and vehicle client gameplay evidence')
    packages=[];failures=[]
    for item in assets.manifest.values():
        if not item['path'].endswith('.uasset'):continue
        try:
            package=decode(item,assets.manifest);packages.append(package)
            print('PACKAGE',Path(item['path']).name,sorted({e['class'].rsplit('.',1)[-1] for e in package['exports']})[:5],flush=True)
        except Exception as error:failures.append({'asset':item['path'],'error':str(error)})
    extraction.write_json(ROOT/'decoded-packages.json',{'packages':packages,'failures':failures})
    print('DECODE_SUMMARY',len(packages),'packages;',len(failures),'failures',flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--stage',choices=('seed','deps','gameplay','decode'),default='seed')
    main(parser.parse_args().stage)
