"""Read-only native-code boundary diagnostics, not a verified physics model."""
import argparse
import hashlib
import json
import re
import struct
import sys

sys.dont_write_bytecode=True
from extract_pc_vehicle_targets import ROOT
from extract_pc_trench import write_json
from inspect_pc_levelution_native import EXE,PeReader


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--filter',default=r'CruiseMissileMovementComponent::(?:TickComponent|Compute|Update|Set|Init)|WeaponProjectileMovementComponent::(?:Compute|UpdateProjectileMovementImpl)')
    args=parser.parse_args();dest=ROOT/'ballistics/native';dest.mkdir(parents=True,exist_ok=True)
    pe=PeReader(EXE)
    names=re.compile(rb'(?:UGPCruiseMissileMovementComponent|UGPWeaponProjectileMovementComponent|FProjectileTrajectory|UGPProjectileMovementComponent)::[A-Za-z0-9_]+')
    labels={pe.image_base+pe.rva(m.start()):m.group().decode('ascii') for m in names.finditer(pe.data)}
    rows=[]
    pattern=re.compile(rb'[\x48\x4c]\x8d[\x05\x0d\x15\x1d\x25\x2d\x35\x3d]....',re.DOTALL)
    for sec in pe.sections:
        if not sec['flags']&0x20000000:continue
        adjustment=pe.image_base+sec['rva']-sec['raw']
        for match in pattern.finditer(pe.data,sec['raw'],sec['raw']+sec['raw_size']):
            va=match.start()+adjustment;target=va+7+struct.unpack_from('<i',pe.data,match.start()+3)[0]
            if target not in labels:continue
            function=pe.function(va-pe.image_base)
            if function:rows.append({'label':labels[target],'reference_rva':va-pe.image_base,'begin':function[0],'end':function[1]})
    functions={row['begin']:row['end'] for row in rows if re.search(args.filter,row['label'])}
    diagnostics=[]
    for begin,end in sorted(functions.items()):
        instructions=pe.instructions(begin,end);related=[r for r in rows if r['begin']==begin]
        name=re.sub(r'[^A-Za-z0-9_-]','_',related[0]['label']);file=f'{begin:08x}-{name}.asm'
        covered=sum(len(i.bytes) for i in instructions);targets={i.address-pe.image_base for i in instructions}
        aligned=all(r['reference_rva'] in targets for r in related)
        lines=['; Offline diagnostic only: no exact native physics has been established.',
               f'; Source RVA {begin:#x}..{end:#x}, decoded {covered}/{end-begin} bytes']
        lines.extend(f'{i.address-pe.image_base:08x}  {i.bytes.hex():24} {i.mnemonic:8} {i.op_str}' for i in instructions)
        (dest/file).write_text('\n'.join(lines)+'\n','utf-8')
        diagnostics.append({'begin_rva':begin,'end_rva':end,'labels':[r['label'] for r in related],
                            'label_reference_instruction_alignment_verified':aligned,'decoded_bytes':covered,
                            'source_bytes':end-begin,'source_sha256':hashlib.sha256(pe.data[pe.offset(begin):pe.offset(begin)+end-begin]).hexdigest(),
                            'file':file,'native_physics_logic_verified':False})
    write_json(dest/'function-evidence.json',{'source_executable':str(EXE),'source_bytes':EXE.stat().st_size,
              'source_mtime_ns':EXE.stat().st_mtime_ns,'source_sha256':hashlib.sha256(pe.data).hexdigest(),
              'profile_labels':sorted(set(labels.values())),'label_references':rows,'functions':diagnostics,
              'scope':'Read-only static inspection. Names/boundaries do not prove a recovered movement algorithm.'})
    print('NATIVE_AUDIT',len(labels),'labels',len(rows),'references',len(diagnostics),'diagnostic bodies',flush=True)
    for row in diagnostics:print(hex(row['begin_rva']),row['decoded_bytes'],'/',row['source_bytes'],','.join(row['labels']),flush=True)


if __name__=='__main__':main()
