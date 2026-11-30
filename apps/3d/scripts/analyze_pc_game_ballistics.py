"""Offline client evidence for Uluru's missile and tank APFSDS game parameters.

These are video-game parameters, not real-world weapon calculations. No game
process, hooks, memory reads, network gameplay, or installation changes.
"""
import argparse
import hashlib
import json
import sys

sys.dont_write_bytecode=True
from extract_pc_vehicle_targets import ROOT,extraction
from extract_pc_trench import write_json
from pc_vehicle_game_values import GameTableDecoder,analyze_pc_commander,recovery
from read_plain_unreal_packages import read_package,read_properties
from list_plain_pak_assets import Cursor


def extract():
    assets=extraction.Assets()
    refs=['/Game/DataTables/WeaponBase/WeaponAttributeTable',
          '/Game/RedirectDataTables/BP/DataTables/WeaponBase/WeaponAttributeTable',
          '/Game/RedirectDataTables/MP/DataTables/WeaponBase/WeaponAttributeTable',
          '/Game/R13N/Common/Base/DataTables/Ammo/WeaponBulletGroupData',
          '/Game/BluePrints/Weapons/Common/Bullet/Projectile/WeaponM1Tank_BP']
    assets.extract_entries(assets.package_files(refs),'weapon ID to projectile configuration evidence')


def decode():
    manifest=json.loads((ROOT/'extraction-manifest.json').read_text('utf-8'))
    results=[]
    for entry in manifest.values():
        if not entry['path'].endswith('.uasset') or '/DataTables/' not in entry['path']:continue
        row={'source_path':entry['path']}
        try:row.update(decode_client_table(entry,manifest))
        except Exception as error:row.update(error=type(error).__name__+': '+str(error))
        results.append(row)
        print('GAME_TABLE',entry['path'].split('/Content/',1)[1],row.get('row_count'),row.get('unknown_fields'),row.get('error'),flush=True)
    write_json(ROOT/'game-tables.json',results)


def decode_client_table(entry,manifest):
    header=(ROOT/entry['file']).read_bytes()
    payload_entry=manifest[entry['path'][:-7].casefold()+'.uexp']
    data=(ROOT/payload_entry['file']).read_bytes()
    if hashlib.sha256(header).hexdigest()!=entry['sha256'] or hashlib.sha256(data).hexdigest()!=payload_entry['sha256']:
        raise ValueError('Source table hash changed')
    package,fname,resolve=read_package(header)
    exports=[e for e in package['exports'] if e['class'] in ('/Script/Engine.DataTable','/Script/DataTableDelta.DataTableDeltaReadOnlyTable')]
    if len(exports)!=1:raise ValueError('Not a unique supported table export')
    export=exports[0];start=export['serial_offset']-len(header);end=start+export['serial_size']
    if end+4!=len(data) or data[end:]!=b'\xc1\x83\x2a\x9e':raise ValueError('Source header/export pair disagrees')
    properties,stop=read_properties(data,start,end,fname,resolve)
    cursor=Cursor(data,stop)
    if cursor.number('i')!=0:raise ValueError('Unsupported object GUID')
    count=cursor.number('i')
    if not 0<=count<=100000:raise ValueError('Invalid row count')
    decoder=GameTableDecoder(package,data,fname,resolve);rows=[]
    for _ in range(count):
        name=fname(cursor);fields,cursor.pos=decoder.fields(cursor.pos,end);rows.append({'row_name':name,**fields})
    if cursor.pos!=end:raise ValueError('Table rows did not consume exact export bounds')
    return {'header_sha256':entry['sha256'],'payload_sha256':payload_entry['sha256'],
            'source_class':export['class'],'row_count':count,'end_verified':True,
            'unknown_fields':{str(k):v for k,v in decoder.unknown.items()},'rows':rows}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--stage',choices=('extract','decode'),required=True)
    args=parser.parse_args();globals()[args.stage]()
