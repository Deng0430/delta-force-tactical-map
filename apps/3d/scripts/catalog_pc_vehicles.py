"""Bounded named-index discovery for PC game vehicle art and projectile data.

Only reads the already validated local directory caches. Does not scan memory,
run the game, alter Paks, or expose resource keys.
"""
import collections
import gzip
import json
from pathlib import Path
import re
import sys

sys.dont_write_bytecode=True
from project_paths import RESOURCES
from extract_pc_trench import CACHE, GAME, priority, write_json

OUT=RESOURCES/'pc-1.101.37119.18/vehicles-and-game-ballistics'
VEHICLE=re.compile(r'M1A4|M1A2|M1A1|Abrams|MainBattle|\bMBT\b|LAV|\bIFV\b|BTR|BMP|BMD|ArmoredVehicle|ArmouredVehicle|Vehicle/Tank|Vehicles/Tank|VehicleTable|VehicleAppearanceTable|VehicleWeapon',re.I)
BALLISTIC=re.compile(r'APFSDS|Sabot|Armou?rPierc|Uluru|巡飞|C402|CruiseMissile|Switchblade|SuicideDrone|PatrolMissile|Loiter|Ballistic|Projectile|Bullet|Missile|DFMWeaponTable|WeaponInfoTable|VehicleWeapon|DataTables/(Vehicle|WeaponBase)/',re.I)


def main():
    OUT.mkdir(exist_ok=True)
    found={};counts=collections.Counter()
    for number,file in enumerate(sorted(CACHE.glob('*.json.gz')),1):
        with gzip.open(file,'rt',encoding='utf-8') as handle:index=json.load(handle)
        for entry in index['matches']:
            path=entry['path'];veh=bool(VEHICLE.search(path));ball=bool(BALLISTIC.search(path))
            if not (veh or ball):continue
            key=path.casefold();prior=found.get(key)
            if prior is None or priority(index['pak'])>priority(prior['pak']):
                found[key]={**entry,'pak':index['pak'],'vehicle_match':veh,'ballistics_match':ball}
        if number%60==0:print('INDEXES',number,'matches',len(found),flush=True)
    rows=sorted(found.values(),key=lambda r:r['path'].casefold())
    groups=collections.Counter('/'.join(r['path'].split('/')[5:9]) for r in rows if r['vehicle_match'])
    relevant=[r for r in rows if Path(r['path']).suffix in ('.uasset','.lua')]
    report={'game_root':str(GAME),'entries':rows,'entry_count':len(rows),'vehicle_prefixes':dict(groups.most_common(45)),
            'scope':'Cached verified named indexes only; client game data, not real-world weapons.'}
    write_json(OUT/'asset-catalog.json',report)
    print(json.dumps({'matches':len(rows),'vehicle_prefixes':groups.most_common(30),
        'vehicle_headers':[r['path'] for r in relevant if r['vehicle_match']][:100],
        'ballistics_scripts_and_tables':[r['path'] for r in relevant if r['ballistics_match'] and
            (r['path'].endswith('.lua') or '/DataTables/' in r['path'])][:120]},ensure_ascii=False,indent=2),flush=True)


if __name__=='__main__':main()
