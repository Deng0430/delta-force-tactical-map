"""Decode genuine PC vehicle mesh pieces with the validated static reader."""
import json
import re
import sys

sys.dont_write_bytecode=True
from extract_pc_vehicle_targets import ROOT
import extract_pc_trench
extract_pc_trench.OUT=ROOT
import prepare_pc_trench


def main():
    packages=json.loads((ROOT/'decoded-packages.json').read_text('utf-8'))['packages']
    refs={}
    for package in packages:
        if '/Models/Vehicles/' not in package['asset']:continue
        if re.search(r'_COL\.uasset|Destructed|_Body_COL',package['asset'],re.I):continue
        if any(e['class']=='/Script/Engine.StaticMesh' for e in package['exports']):
            ref='/Game/'+package['asset'].split('/Content/',1)[1][:-7];refs[ref]=1
    extract_pc_trench.write_json(ROOT/'mesh-references.json',refs)
    prepare_pc_trench.OUT=ROOT;prepare_pc_trench.SOURCE=ROOT/'source-data'
    prepare_pc_trench.meshes()


if __name__=='__main__':main()
