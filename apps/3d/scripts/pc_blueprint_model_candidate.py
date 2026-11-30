"""Merge proven Blueprint default-state structures into isolated model candidates.

Base geometry/material catalogues and delivered models are not rewritten until
an explicit publish of independently validated candidates. Supplemental source
geometry stays at its highest validated LOD for height baking and inspection.
"""
import argparse
import collections
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys

sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parent))
from project_paths import RESOURCES,PROJECT_ROOT
from published_export_cache import restore_published_exports

KEYS=('ascension','threshold','navalbattle-height')
STEMS={'ascension':'ascension','threshold':'threshold','navalbattle-height':'navalbattle'}
CANDIDATE='candidate-blueprint-20261112'


def read(path):return json.loads(path.read_text('utf-8'))


def write(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')


def setup(key,where):
    import pc_map_light
    common,_=pc_map_light.profile(key,readers=False)
    base=common.ROOT
    root=base if where=='base' else base/('blueprint-supplement' if where=='supplement' else CANDIDATE)
    common.ROOT=root;common.SOURCE=root/'source-data';common.WORK=root/'material-data'
    common.EXPORT=root/'exports'
    common.PROFILE=dict(common.PROFILE,id=key+'-blueprint-unbroken-light-128-256-v2',
        blueprint_structures='Highest validated source LOD; preserve main shell completeness',
        default_state='Unbroken Blueprint default components with effective instance overrides')
    return common,base


def material_stage(key,stage):
    common,_=setup(key,'supplement')
    import prepare_pc_skyline_textures as impl
    # All module paths are bound to this independent supplement by configure().
    if stage=='collect':impl.collect()
    elif stage=='sections':impl.sections()
    elif stage=='recipes':impl.materials.recipes()
    elif stage=='textures':impl.textures()


def hardlink_or_copy(source,target):
    target.parent.mkdir(parents=True,exist_ok=True)
    if target.exists():
        if source.stat().st_size!=target.stat().st_size:
            raise ValueError('Changed candidate link target: '+str(target))
        return
    try:os.link(source,target)
    except OSError:shutil.copy2(source,target)


def relative_file(value,original,destination):
    return os.path.relpath((original/value).resolve(),destination.resolve()).replace('\\','/')


def merge(key):
    common,base=setup(key,'candidate')
    sup=base/'blueprint-supplement';dest=common.ROOT
    if not (sup/'source-data/mesh-manifest.json').exists():raise FileNotFoundError('Supplement not ready')
    inputs=[base,sup]
    mesh_by_id={};instance_by_id={};seen_transforms=set();added=[]
    definitions=dict(meshes={},overrides=[],material_references=[])
    sections=dict(meshes={},failures=[])
    portable=dict(materials={},failures=[],source_platform='PC',direct_source_basecolor=0,
                  static_multilayer_previews=0,constant_or_unresolved=0,exact_original_shader=False,
                  preview_profile=common.PROFILE)
    overrides={};refs=set();source_reports=[]
    for root in inputs:
        source=root/'source-data';work=root/'material-data'
        library=read(source/'mesh-manifest.json');assembly=read(source/'assembly-manifest.json')
        if library.get('failures') or assembly.get('failures'):
            raise ValueError('Unresolved source failures: '+str(root))
        new_ids=set();replaced_ids=set()
        for info in library['meshes']:
            ident=info['id']
            if ident in mesh_by_id:
                if info['asset']!=mesh_by_id[ident]['asset']:raise ValueError('Mesh id collision')
                if root!=sup:continue
                # Reuse the geometry across all placements, but upgrade a
                # shared structural asset to its supplemental highest source
                # LOD instead of silently reusing the old light prototype.
                replaced_ids.add(ident)
            info=dict(info);info['geometry']=relative_file(info['geometry'],source,common.SOURCE)
            if info.get('header'):info['header']=relative_file(info['header'],root,dest)
            info['buffer']=dict(info['buffer'])
            info['buffer']['file']=relative_file(info['buffer']['file'],root,dest)
            info['all_validated_lods']=[dict(lod,file=relative_file(lod['file'],root,dest))
                                        for lod in info.get('all_validated_lods',[])]
            info['original_catalogue']=str((source/'mesh-manifest.json').relative_to(PROJECT_ROOT)).replace('\\','/')
            mesh_by_id[ident]=info;new_ids.add(ident)
        for item in assembly['instances']:
            if item['mesh_id'] not in mesh_by_id:raise ValueError('Unknown assembly mesh')
            import numpy as np
            signature=(item['mesh_id'],tuple(np.round(np.asarray(item['matrix_blender']).ravel(),5)))
            if signature in seen_transforms:continue
            if item['id'] in instance_by_id:raise ValueError('Assembly id collision')
            seen_transforms.add(signature);instance_by_id[item['id']]=dict(item)
            if root==sup:added.append(item['id'])
        slots=read(work/'mesh-material-slots.json')
        defs=slots['meshes']
        for ident in new_ids:
            if ident not in defs:raise ValueError('Missing source material slots: '+ident)
            definitions['meshes'][ident]=defs[ident]
        for item in slots['overrides']:overrides[item['package'],item['component']]=item
        refs.update(slots['material_references'])
        sec=read(work/'mesh-sections.json')
        if sec['failures']:raise ValueError('Unresolved source material sections')
        for ident in new_ids:sections['meshes'][ident]=sec['meshes'][ident]
        mats=read(work/'preview-light/portable-materials.json')
        if mats['failures']:raise ValueError('Unresolved portable material failures')
        for name,recipe in mats['materials'].items():
            if name in portable['materials']:continue
            recipe=dict(recipe)
            for field in ('color_png','normal_png','blend_mask_png'):
                if recipe.get(field):recipe[field]=relative_file(recipe[field],work,common.WORK)
            portable['materials'][name]=recipe
        source_reports.append(dict(root=str(root.relative_to(PROJECT_ROOT)).replace('\\','/'),
            source_meshes=len(library['meshes']),source_instances=len(assembly['instances']),
            mesh_manifest_sha256=hashlib.sha256((source/'mesh-manifest.json').read_bytes()).hexdigest(),
            assembly_manifest_sha256=hashlib.sha256((source/'assembly-manifest.json').read_bytes()).hexdigest(),
            added_unique_meshes=len(new_ids-replaced_ids),upgraded_shared_meshes=len(replaced_ids),supplement=root==sup))
    instances=list(instance_by_id.values());meshes=list(mesh_by_id.values())
    if key=='ascension':
        required='/SM_GeneBatch_H0_FF9FE36755AE135C67CE4BB3EC5749EA'
        shells=[i for i in instances if i['asset'].endswith(required)
                and 1920<i['matrix_blender'][0][3]<2020 and 1680<i['matrix_blender'][1][3]<1770]
        if len(shells)!=2 or not all(i['id'] in added and i['render_role']=='source_geometry' for i in shells):
            raise ValueError('B1 regression: both proven inherited warehouse shells must be visible in candidate')
    definitions.update(overrides=list(overrides.values()),material_references=sorted(refs))
    portable['direct_source_basecolor']=sum(m.get('source_family')=='source_basecolor' for m in portable['materials'].values())
    portable['static_multilayer_previews']=sum('multilayer' in m.get('source_family','') for m in portable['materials'].values())
    portable['constant_or_unresolved']=sum(not m.get('color_png') for m in portable['materials'].values())
    library=dict(source_platform='PC',meshes=meshes,failures=[],requested_meshes=len(meshes),decoded_meshes=len(meshes),
                 vertices=sum(m['buffer']['vertex_count'] for m in meshes),
                 triangles=sum(m['buffer']['triangle_count'] for m in meshes),
                 base_light_source_and_highest_blueprint_shells=True)
    assembly=dict(source_platform='PC',instances=instances,failures=[],skipped={},
        groups=dict(collections.Counter(i['scene_group'] for i in instances)),
        unique_meshes=len({i['mesh_id'] for i in instances}),complete_game_level=False,
        placement_source='Base source matrices plus inherited Blueprint unbroken default components',
        supplemental_blueprint_instances=added)
    write(common.SOURCE/'mesh-manifest.json',library)
    write(common.SOURCE/'assembly-manifest.json',assembly)
    write(common.WORK/'mesh-material-slots.json',definitions)
    write(common.WORK/'mesh-sections.json',sections)
    write(common.WORK/'preview-light/portable-materials.json',portable)
    for name in ('terrain-heightfield.npz','terrain-native-hole-data.npz','terrain-recovery-report.json'):
        source=base/'source-data'/name
        if source.exists():hardlink_or_copy(source,common.SOURCE/name)
    ground=base/'material-data/preview-light/ground'
    for path in ground.rglob('*'):
        if path.is_file():hardlink_or_copy(path,common.WORK/'preview-light/ground'/path.relative_to(ground))
    report=dict(map=common.NAME,candidate_only=True,sources=source_reports,
                meshes=len(meshes),instances=len(instances),supplemental_instances=len(added),
                vertices=library['vertices'],triangles=library['triangles'],profile=common.PROFILE)
    write(dest/'candidate-source-report.json',report)
    print('BLUEPRINT_CANDIDATE_MERGED',json.dumps(report,ensure_ascii=False),flush=True)


def run(key,stage,rebuild=False,no_render=False):
    common,base=setup(key,'candidate');stem=STEMS[key]+'-pc-textured'
    # Explicit rebuild starts a fresh isolated candidate. Other stages may
    # rehydrate a published, hash-verified cache without writing through links.
    if not (stage=='build' and rebuild):
        restore_published_exports(common.ROOT,base/'exports')
    if stage=='build':
        import build_pc_skyline as impl
        impl.MODEL_STEM=stem;impl.TERRAIN_STEP=4;impl.build(rebuild,no_render)
    elif stage=='export':
        import export_pc_skyline_glb as impl
        impl.MODEL_STEM=stem;impl.TERRAIN_STEP=4;impl.main(rebuild)
    else:
        import validate_pc_skyline as impl
        impl.MODEL_STEM=stem
        if stage=='validate-blend':impl.blend()
        elif stage=='validate-glb':impl.glb()


def publish(key):
    common,base=setup(key,'candidate');stem=STEMS[key]+'-pc-textured'
    restore_published_exports(common.ROOT,base/'exports')
    import validate_pc_skyline
    fingerprints=validate_pc_skyline.catalogue_fingerprints()
    for source in read(common.ROOT/'candidate-source-report.json')['sources']:
        root=PROJECT_ROOT/source['root']
        for name,field in (('mesh-manifest.json','mesh_manifest_sha256'),('assembly-manifest.json','assembly_manifest_sha256')):
            if hashlib.sha256((root/'source-data'/name).read_bytes()).hexdigest()!=source[field]:
                raise ValueError('Original source catalogue changed after candidate merge')
    records=[]
    for ext,name in (('.blend','blend-validation-report.json'),('.glb','glb-validation-report.json')):
        path=common.EXPORT/(stem+ext);check=read(common.EXPORT/name)
        if check.get('source_catalogue_sha256')!=fingerprints:
            raise ValueError('Candidate source catalogue changed since independent validation')
        with path.open('rb') as handle:digest=hashlib.file_digest(handle,'sha256').hexdigest()
        if check['sha256']!=digest or check['bytes']!=path.stat().st_size:
            raise ValueError('Candidate changed since validation')
        records.append(dict(name=path.name,bytes=path.stat().st_size,sha256=digest))
    previous=common.ROOT/'previous-valid-delivery'
    destination=base/'exports';destination.mkdir(exist_ok=True)
    if (base/'validated-models.json').exists():
        hardlink_or_copy(base/'validated-models.json',previous/'validated-models.json')
    names=[r['name'] for r in records]+['textured-build-report.json','glb-build-report.json',
             'blend-validation-report.json','glb-validation-report.json',
             'textured-top.png','textured-overview.png','textured-detail.png']
    for name in names:
        target=destination/name
        if target.exists():hardlink_or_copy(target,previous/name)
    # Copying into a fresh temporary sibling avoids partially written delivery
    # and also breaks hardlinks retained as the previous validated version.
    for name in names:
        source=common.EXPORT/name
        if not source.exists():continue
        temporary=destination/(name+'.candidate-copy')
        shutil.copy2(source,temporary);os.replace(temporary,destination/name)
    registry=dict(map=common.NAME,source_platform='PC',candidate_merged_sources=str(common.ROOT.relative_to(PROJECT_ROOT)).replace('\\','/'),
                  files=[dict(relative_path=str((destination/r['name']).relative_to(PROJECT_ROOT)).replace('\\','/'),
                              bytes=r['bytes'],sha256=r['sha256']) for r in records],
                  blueprint_default_structures_restored=True)
    registry['catalog_files']=[registry['files'][0]['relative_path']]
    registry['validation_reports']=[str((destination/n).relative_to(PROJECT_ROOT)).replace('\\','/') for n in
                                    ('blend-validation-report.json','glb-validation-report.json')]
    write(base/'validated-models.json',registry)
    write(common.ROOT/'publish-report.json',dict(published=registry,previous_delivery_retained=str(previous)))
    print('BLUEPRINT_CANDIDATE_PUBLISHED',json.dumps(registry,ensure_ascii=False),flush=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map',choices=KEYS,required=True)
    parser.add_argument('--stage',choices=('supp-collect','supp-sections','supp-recipes','supp-textures',
        'merge','build','export','validate-blend','validate-glb','publish'),required=True)
    parser.add_argument('--rebuild',action='store_true');parser.add_argument('--no-render',action='store_true')
    args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else None)
    if args.stage.startswith('supp-'):material_stage(args.map,args.stage[5:])
    elif args.stage=='merge':merge(args.map)
    elif args.stage=='publish':publish(args.map)
    else:run(args.map,args.stage,args.rebuild,args.no_render)


if __name__=='__main__':main()
