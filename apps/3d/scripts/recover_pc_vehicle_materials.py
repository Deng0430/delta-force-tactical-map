"""Reuse validated PC material recovery in the isolated vehicle output only."""
import argparse
import collections
import json
import sys

sys.dont_write_bytecode=True
from extract_pc_vehicle_targets import ROOT
import extract_pc_trench
extract_pc_trench.OUT=ROOT
import prepare_pc_trench
prepare_pc_trench.OUT=ROOT;prepare_pc_trench.SOURCE=ROOT/'source-data'
import recover_pc_trench_materials as materials
materials.OUT=ROOT;materials.SOURCE=ROOT/'source-data';materials.WORK=ROOT/'material-data'


def collect_skeletal():
    work=materials.WORK
    skeletal=json.loads((work/'skeletal-material-slots.json').read_text('utf-8'))['meshes']
    slots_path=work/'mesh-material-slots.json';slots=json.loads(slots_path.read_text('utf-8'))
    refs={slot['MaterialInterface'].split('.')[0] for mesh in skeletal.values() for slot in mesh['material_slots']}
    slots['material_references']=sorted(set(slots['material_references'])|refs)
    extract_pc_trench.write_json(slots_path,slots)
    old=json.loads((work/'material-packages.json').read_text('utf-8'))
    packages=old['packages'];textures=set(old['texture_references']);missing=set(old['missing'])
    assets=extract_pc_trench.Assets();frontier=refs-set(packages);seen=set(packages)
    for level in range(10):
        if not frontier:break
        entries=assets.package_files(frontier);assets.extract_entries(entries,'skeletal source material dependencies '+str(level))
        next_refs=set();seen.update(frontier)
        for ref in sorted(frontier):
            key=(extract_pc_trench.source_path(ref)+'.uasset').casefold()
            if key not in assets.manifest:missing.add(ref);continue
            package=materials.decode(ref,assets.manifest);packages[ref]=package
            for obj in package['imports']:
                if not obj['path'].startswith('/Game/'):continue
                path=obj['path'].split('.')[0]
                if obj['class'] in ('Material','MaterialInstanceConstant','VirtualMaterialInstanceConstant'):next_refs.add(path)
                elif obj['class'] in ('Texture2D','Texture2DArray','TextureCube','VirtualTexture2D','TextureExternal'):textures.add(path)
        frontier=next_refs-seen
    if frontier:raise ValueError('Material graph exceeded bounded depth')
    assets.extract_entries(assets.package_files(textures),'source skeletal textures')
    extract_pc_trench.write_json(work/'material-packages.json',{'packages':packages,'texture_references':sorted(textures),'missing':sorted(missing)})
    print('SKELETAL_DEPENDENCIES',len(packages),'materials',len(textures),'textures',len(missing),'missing',flush=True)


def bake():
    import bake_pc_trench_materials as portable
    portable.OUT=ROOT;portable.WORK=materials.WORK
    recipes=json.loads((materials.WORK/'material-recipes.json').read_text('utf-8'))['materials']
    portable.active_materials=lambda:collections.Counter({path:1 for path in recipes})
    portable.main()


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--stage',choices=('collect','collect-skeletal','sections','recipes','textures','bake'),required=True)
    args=parser.parse_args()
    if args.stage=='collect':
        file=ROOT/'scene-packages.json'
        if not file.exists():extract_pc_trench.write_json(file,{'packages':[],'scope':'Vehicle mesh slots; scene assembly is recorded separately.'})
        materials.collect()
    elif args.stage=='sections':materials.mesh_sections()
    elif args.stage=='recipes':materials.recipes()
    elif args.stage=='collect-skeletal':collect_skeletal()
    elif args.stage=='bake':bake()
    else:materials.decode_textures()
