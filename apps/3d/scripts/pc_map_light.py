"""Build isolated PC Ascension/Threshold light previews via proven readers.

Only this process's profile is changed; Skyline defaults remain unchanged.
The added installed chunks are indexed separately from the shared old cache.
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys

sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parent))
from project_paths import RESOURCES,PROJECT_ROOT

MAPS={'ascension':('攀升','Iceland'),'threshold':('临界点','Gibraltar'),
      'navalbattle-height':('风暴眼','NavalBattle')}


def classify_nonphysical_volumes(common):
    excluded=[]
    for name in ('assembly-manifest.json','assembly-manifest-highest-source.json'):
        path=common.SOURCE/name
        if not path.exists():continue
        report=json.loads(path.read_text('utf-8'))
        for item in report['instances']:
            if '/fogmesh/' in item['asset'].lower() and '/fog' in item['asset'].lower():
                item['render_role']='source_volume_reference'
                item['nonphysical_volume_reason']='Source fog mesh with volumetric material, not a building/ground surface'
                if name=='assembly-manifest.json':excluded.append(dict(id=item['id'],asset=item['asset'],package=item['package'],component=item['component']))
        report['nonphysical_volume_references']=[i['id'] for i in report['instances'] if i['render_role']=='source_volume_reference']
        path.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    (common.SOURCE/'volume-reference-exclusions.json').write_text(json.dumps(dict(excluded=excluded),ensure_ascii=False,indent=2),encoding='utf-8')
    print('SOURCE_VOLUME_REFERENCES',len(excluded),flush=True)


def profile(key,readers=True):
    import pc_skyline_common as common
    name,world=MAPS[key]
    common.ROOT=RESOURCES/'pc-1.101.37119.18/maps'/key
    common.SOURCE=common.ROOT/'source-data';common.WORK=common.ROOT/'material-data'
    common.EXPORT=common.ROOT/'exports';common.NAME=name;common.WORLD=world
    common.PREFIX='../../../DeltaForce/Content/Maps/BuildMaps_HD/'+world+'/'
    common.PROFILE=dict(common.PROFILE,id=key+'-light-128-256-v1')
    common.ROOT.mkdir(parents=True,exist_ok=True)
    original=common.configure
    def configured():
        extract,prepare,materials,texture=original()
        base=extract.Assets
        class ExtendedAssets(base):
            def __init__(self):
                super().__init__()
                extra=RESOURCES/'pc-1.101.37119.18/map-index-extension-20261112/indexes'
                self.files=list(dict.fromkeys(self.files+sorted(extra.glob('*.json.gz'))))
                if len(self.files)<242:raise ValueError('Missing extended PC indexes')
        extract.Assets=ExtendedAssets
        materials.Assets=ExtendedAssets
        return extract,prepare,materials,texture
    common.configure=configured
    return common,configured() if readers else (None,None,None,None)


def finalize(common,key):
    files=[]
    for suffix,report in (('.blend','blend-validation-report.json'),('.glb','glb-validation-report.json')):
        path=common.EXPORT/(key+'-pc-textured'+suffix)
        validation=json.loads((common.EXPORT/report).read_text('utf-8'))
        with path.open('rb') as handle:digest=hashlib.file_digest(handle,'sha256').hexdigest()
        assert validation['sha256']==digest and validation['bytes']==path.stat().st_size
        files.append(dict(relative_path=path.relative_to(PROJECT_ROOT).as_posix(),bytes=path.stat().st_size,sha256=digest))
    registry=dict(map=common.NAME,source_platform='PC',files=files,catalog_files=[files[0]['relative_path']],
                  validation_reports=[(common.EXPORT/p).relative_to(PROJECT_ROOT).as_posix() for p in
                                      ('blend-validation-report.json','glb-validation-report.json')])
    (common.ROOT/'validated-models.json').write_text(json.dumps(registry,ensure_ascii=False,indent=2),encoding='utf-8')
    path=common.ROOT/'extraction-manifest.json';manifest=json.loads(path.read_text('utf-8'))
    for entry in manifest.values():
        if entry['file'].startswith('raw/'):entry['reextractable_after_validated_cache_cleanup']=True
    path.write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
    print('MAP_FINALIZED',common.NAME,files,flush=True)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--map',choices=MAPS,required=True)
    p.add_argument('--stage',choices=('scenes','meshes','geometry','placements','terrain','light-geometry','roles',
                                    'collect','sections','recipes','textures','ground','build','export','validate-blend','validate-glb','finalize'),required=True)
    p.add_argument('--rebuild',action='store_true');p.add_argument('--no-render',action='store_true')
    args=p.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else None)
    common,(extract,prepare,materials,texture)=profile(args.map,readers=args.stage not in ('build','validate-blend'))
    if args.stage in ('scenes','meshes','geometry','placements','terrain','light-geometry'):
        import extract_pc_skyline as impl
        if args.stage=='light-geometry':
            source=common.SOURCE/'assembly-manifest.json';saved=common.SOURCE/'assembly-manifest-highest-source.json'
            if source.exists() and not saved.exists():saved.write_bytes(source.read_bytes())
        sys.argv=['extract_pc_skyline.py','--stage',args.stage];impl.main()
        if args.stage=='placements':classify_nonphysical_volumes(common)
    elif args.stage=='roles':classify_nonphysical_volumes(common)
    elif args.stage in ('collect','sections','recipes','textures','ground'):
        import prepare_pc_skyline_textures as impl
        if args.stage=='collect':impl.collect()
        elif args.stage=='sections':impl.sections()
        elif args.stage=='recipes':materials.recipes()
        elif args.stage=='textures':impl.textures()
        else:impl.ground()
    elif args.stage=='build':
        import build_pc_skyline as impl
        impl.MODEL_STEM=args.map+'-pc-textured';impl.TERRAIN_STEP=4;impl.build(args.rebuild,args.no_render)
    elif args.stage=='export':
        import export_pc_skyline_glb as impl
        impl.MODEL_STEM=args.map+'-pc-textured';impl.TERRAIN_STEP=4;impl.main(args.rebuild)
    elif args.stage.startswith('validate-'):
        import validate_pc_skyline as impl
        impl.MODEL_STEM=args.map+'-pc-textured'
        if args.stage=='validate-blend':impl.blend()
        else:impl.glb()
    else:finalize(common,args.map)


if __name__=='__main__':main()
