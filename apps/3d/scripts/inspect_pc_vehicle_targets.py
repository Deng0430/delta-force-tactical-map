"""Compact offline inspection of the selected vehicle assembly and render data."""
import collections
import json
from pathlib import Path
import sys

sys.dont_write_bytecode=True
from extract_pc_vehicle_targets import ROOT
from probe_static_mesh_buffers import SIGNATURE,read_buffer


def main():
    packages=json.loads((ROOT/'decoded-packages.json').read_text('utf-8'))['packages']
    manifest=json.loads((ROOT/'extraction-manifest.json').read_text('utf-8'))
    for package in packages:
        asset=package['asset']
        if '/BluePrints/' in asset and asset.endswith(('BP_Tank_HD.uasset','BP_Tank_HD_New.uasset','BP_LAV25_HD.uasset')):
            print('ASSEMBLY',Path(asset).name,flush=True)
            for i,e in enumerate(package['exports'],1):
                v=e['values']
                wanted={k:x for k,x in v.items() if k in ('StaticMesh','SkeletalMesh','RelativeLocation','RelativeRotation','RelativeScale3D','ChildActorClass','AttachParent','AttachSocketName','ComponentTemplate','ChildNodes','RootNodes','ParentComponentOrVariableName')}
                if wanted:print(json.dumps({'index':i,'name':e['name'],'class':e['class'].rsplit('.',1)[-1],'values':wanted},ensure_ascii=False),flush=True)
        if '/Models/' not in asset or not any(e['class'].endswith(('.StaticMesh','.SkeletalMesh')) for e in package['exports']):continue
        key=asset[:-7].casefold();candidates=[];fail=collections.Counter()
        for suffix in ('.uexp','.ubulk','.uptnl'):
            entry=manifest.get(key+suffix)
            if entry is None:continue
            data=(ROOT/entry['file']).read_bytes()
            for match in SIGNATURE.finditer(data):
                try:
                    info=read_buffer(data,match.start(),allow_extended_layout=True)
                    candidates.append({'suffix':suffix,'vertices':info['vertex_count'],'triangles':info['triangle_count'],'offset':match.start()})
                except Exception as error:fail[str(error)]+=1
        print('GEOMETRY',Path(asset).name,json.dumps({'candidates':candidates,'rejected':dict(fail.most_common(3))}),flush=True)


if __name__=='__main__':main()
