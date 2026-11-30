"""Recover bounded FSkeletalMaterial bindings, without guessing section slots.

Only one-slot reference meshes can be assigned wholesale. Multi-slot meshes
remain unresolved until their original section table is decoded separately.
"""
import hashlib
import json
import math
import sys

sys.dont_write_bytecode=True
from extract_pc_vehicle_targets import ROOT
from extract_pc_trench import write_json
from list_plain_pak_assets import Cursor
from read_plain_unreal_packages import read_package


def main():
    packages=json.loads((ROOT/'decoded-packages.json').read_text('utf-8'))['packages']
    meshes=json.loads((ROOT/'source-data/skeletal-reference-manifest.json').read_text('utf-8'))['meshes']
    manifest=json.loads((ROOT/'extraction-manifest.json').read_text('utf-8'))
    result={}
    for mesh in meshes:
        pkg=next(p for p in packages if p['asset'].endswith(mesh['asset'][6:]+'.uasset'))
        export=next(e for e in pkg['exports'] if e['class']=='/Script/Engine.SkeletalMesh')
        raw=(ROOT/pkg['export_file']).read_bytes()
        entry=manifest[pkg['asset'][:-7].casefold()+'.uexp']
        if hashlib.sha256(raw).hexdigest()!=entry['sha256']:raise ValueError('Source hash changed')
        _,fname,resolve=read_package((ROOT/pkg['header_file']).read_bytes())
        c=Cursor(raw,export['native_offset'])
        # UObject's absent object GUID, FStripDataFlags, FBoxSphereBounds.
        if c.number('i')!=0 or c.read(2)!=b'\x01\x00':raise ValueError('Unsupported skeletal native prefix')
        bounds=[c.number('f') for _ in range(7)]
        if not all(math.isfinite(x) for x in bounds) or min(bounds[3:])<0:raise ValueError('Invalid source bounds')
        count=c.number('i')
        if not 1<=count<=128:raise ValueError('Invalid FSkeletalMaterial count')
        slots=[]
        for _ in range(count):
            material=resolve(c.number('i'));name=fname(c);has_imported=c.number('i')
            if has_imported not in (0,1):raise ValueError('Invalid imported-slot flag')
            imported=fname(c) if has_imported else None
            initialized,override=c.number('i'),c.number('i')
            density=[c.number('f') for _ in range(4)]
            if initialized not in (0,1) or override not in (0,1) or not all(math.isfinite(x) and x>=0 for x in density):
                raise ValueError('Invalid source UVChannelData')
            if not material.startswith('/Game/'):raise ValueError('Non-game skeletal material')
            slots.append({'MaterialInterface':material.split('.')[0],'MaterialSlotName':name,'ImportedMaterialSlotName':imported})
        result[mesh['id']]={'asset':mesh['asset'],'material_slots':slots,'whole_mesh_assignment_verified':count==1,
                            'source_offset':export['native_offset'],'source_sha256':entry['sha256'],
                            'method':'FSkeletalMaterial source table; no inferred material binding'}
    write_json(ROOT/'material-data/skeletal-material-slots.json',{'meshes':result})
    print('SKELETAL_MATERIALS',len(result),'single-slot',sum(m['whole_mesh_assignment_verified'] for m in result.values()),flush=True)


if __name__=='__main__':main()
