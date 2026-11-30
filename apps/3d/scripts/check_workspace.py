"""Check the reorganized workspace without rewriting any original model."""
import ast
import hashlib
import importlib
import json
from pathlib import Path
import re
import subprocess
import sys

sys.dont_write_bytecode = True

from project_paths import PROJECT_ROOT,RESOURCES,legacy_path


def main():
    checks=[]
    absent_authorized_sources=[]
    def check(label,condition):
        if not condition:raise AssertionError(label)
        checks.append(label);print('PASS '+label,flush=True)
    check('no loose Python scripts in root',not list(PROJECT_ROOT.glob('*.py')))
    check('documentation grouped',all(p.name=='README.md' for p in PROJECT_ROOT.glob('*.md')))
    for folder in ['scripts','docs','launchers','resources']:
        check('directory '+folder,(PROJECT_ROOT/folder).is_dir())
    files=list((PROJECT_ROOT/'scripts').glob('*.py'))
    for path in files:ast.parse(path.read_text(encoding='utf-8'))
    check('all Python files parse',bool(files))
    for name in ['inspect_android_apk','list_plain_pak_assets','scan_deltaforce_pak_records',
                 'extract_plain_game_resources','read_plain_unreal_packages','probe_static_mesh_buffers',
                 'inspect_cracked_detail','assemble_cracked_buildings','extract_selected_maps','analyze_selected_maps']:
        importlib.import_module(name)
    check('resource and shared geometry imports',True)
    catalog=json.loads((PROJECT_ROOT/'launchers/models.json').read_text(encoding='utf-8'))
    pc_registry_path=RESOURCES/'pc-models-20261111.json'
    pc_registry=json.loads(pc_registry_path.read_text(encoding='utf-8')) if pc_registry_path.exists() else None
    skyline_registry_path=RESOURCES/'pc-skyline-models-20261112.json'
    skyline_registry=json.loads(skyline_registry_path.read_text(encoding='utf-8')) if skyline_registry_path.exists() else None
    light_map_registries=[]
    for choice,key in (('7','ascension'),('8','threshold')):
        path=RESOURCES/'pc-1.101.37119.18/maps'/key/'validated-models.json'
        if path.exists():light_map_registries.append((choice,key,json.loads(path.read_text(encoding='utf-8'))))
    choices=[entry['id'] for entry in catalog['models']]
    expected_choices=['1','2','3','4']+(['5'] if pc_registry else [])+(['6'] if skyline_registry else [])+[c for c,_,_ in light_map_registries]
    check('unique menu choices',choices==expected_choices)
    check('ASCII PowerShell launcher',(PROJECT_ROOT/'scripts/open_model.ps1').read_bytes().isascii())
    check('configured Blender executable',Path(catalog['blender']).is_file())
    for entry in catalog['models']:
        check('catalog model '+entry['id'],(PROJECT_ROOT/entry['file']).is_file())
    for path in [PROJECT_ROOT/'打开模型.cmd',*(PROJECT_ROOT/'launchers').glob('*.cmd')]:
        raw=path.read_bytes()
        check('ASCII-only CMD '+path.name,raw.isascii())
        check('Windows CRLF launcher '+path.name,not re.search(rb'(?<!\r)\n',raw) and b'\r\n' in raw)
        check('CMD has no UTF8 BOM '+path.name,not raw.startswith(b'\xef\xbb\xbf'))
        text=path.read_text(encoding='utf-8')
        matches=re.findall(r'=%~dp0([^"\r\n]+\.blend)',text)
        for relative in matches:
            check('launcher target '+path.name,(path.parent/relative).resolve().is_file())
        selections=choices if path.parent==PROJECT_ROOT else [None]
        for selection in selections:
            # CMD parses quotes differently from the C argv convention used by
            # subprocess's sequence escaping. Pass its /s /c wrapper explicitly.
            command=f'cmd.exe /d /s /c ""{path}" --check'+(f' {selection}' if selection is not None else '')+'"'
            result=subprocess.run(command,capture_output=True,timeout=15,
                                  creationflags=subprocess.CREATE_NO_WINDOW)
            if result.returncode or b'MAP_LAUNCHER_CHECK_OK' not in result.stdout:
                print((result.stdout+result.stderr).decode('utf-8',errors='replace'),flush=True)
            check('CMD execution '+path.name+(f' {selection}' if selection else ''),
                  result.returncode==0 and b'MAP_LAUNCHER_CHECK_OK' in result.stdout)
    for codepage in (936,65001):
        command=f'cmd.exe /d /s /c "chcp {codepage}>nul & call "{PROJECT_ROOT / "打开模型.cmd"}" --menu"'
        result=subprocess.run(command,capture_output=True,timeout=20,creationflags=subprocess.CREATE_NO_WINDOW)
        output=result.stdout.decode('utf-8',errors='strict')
        check('complete menu executes from codepage '+str(codepage),result.returncode==0 and not result.stderr and 'MAP_MENU_CHECK_OK' in output)
        for entry in catalog['models']:
            check('menu text '+str(codepage)+' '+entry['id'],f"{entry['id']}. {entry['label']}" in output)
        check('no CMD parser errors '+str(codepage),'not recognized' not in output and 'Error:' not in output)
    cleanup=json.loads((RESOURCES/'cleanup-20261110.json').read_text(encoding='utf-8'))
    check('recoverable cleanup completed',cleanup['status']=='completed' and
          cleanup['method']=='Windows recycle bin; no permanent deletion' and
          cleanup['retained_model_hashes_unchanged'])
    retired={Path(item['relative_path']) for item in cleanup['recycled_targets']}
    for item in cleanup['recycled_targets']:
        # Python caches may be regenerated by other tools; they are not assets.
        if item['category']!='python-cache':
            check('retired file absent '+item['relative_path'],not (PROJECT_ROOT/item['relative_path']).exists())
    retained={Path(item['relative_path']):item for item in cleanup['retained_files']}
    additional=json.loads((RESOURCES/'additional-models-20261110.json').read_text(encoding='utf-8'))
    extra_cleanup=json.loads((RESOURCES/'additional-preview-cleanup-20261110.json').read_text(encoding='utf-8'))
    check('temporary inspection cleanup completed',extra_cleanup['status']=='completed' and extra_cleanup['method']=='Windows recycle bin')
    for item in extra_cleanup['recycled']:
        if item['relative_path']!='scripts/__pycache__':
            check('inspection or superseded entry absent '+item['relative_path'],not (PROJECT_ROOT/item['relative_path']).exists())
    for item in additional['files']:
        relative=Path(item['relative_path'])
        check('new preview is not overwriting a baseline model '+relative.name,relative not in retained)
        retained[relative]=item
    catalog_files={Path(p) for p in additional['catalog_files']}
    if pc_registry:
        check('PC registry scope',pc_registry['source_platform']=='PC' and len(pc_registry['files'])==2)
        catalog_files.update(Path(p) for p in pc_registry['catalog_files'])
        for item in pc_registry['files']:
            relative=Path(item['relative_path'])
            check('PC model does not overwrite existing baseline '+relative.name,relative not in retained)
            retained[relative]=item
        validation=json.loads((PROJECT_ROOT/pc_registry['validation_report']).read_text(encoding='utf-8'))
        check('PC scene reopened and GLB reimported',validation['source_platform']=='PC' and
              validation['blend_reopened'] and validation['glb_reimported'] and validation['no_external_file_dependencies'])
        if any('trench-pc-textured' in p for p in pc_registry['catalog_files']):
            check('PC textures and original material bindings validated',validation['textures_restored'] and
                  validation['original_material_slots_verified'] and validation['source_component_material_overrides_verified'] and
                  validation['packed_source_image_hashes_checked']>100)
            retirement=json.loads((RESOURCES/'pc-1.101.37119.18/maps/trench/white-retirement.json').read_text(encoding='utf-8'))
            check('PC white model recoverably retired after replacement validation',retirement['status']=='completed' and
                  retirement['method']=='Windows recycle bin' and retirement['sources_untouched'])
            for item in retirement['recycled']:
                check('retired PC white preview absent '+Path(item['relative_path']).name,not (PROJECT_ROOT/item['relative_path']).exists())
            profile=validation.get('texture_preview_profile') or {}
            if profile.get('id','').startswith('lightweight'):
                check('PC lightweight texture resolution profile',profile['albedo_max_pixels']==256 and
                      profile['normal_max_pixels']==128 and profile['terrain_inner_pixels']==256 and not profile['geometry_decimation'])
                replacement=json.loads((RESOURCES/'pc-1.101.37119.18/maps/trench/light-preview-replacement.json').read_text(encoding='utf-8'))
                check('previous high-volume PC exports recoverably replaced',replacement['status']=='completed' and
                      replacement['geometry_and_placements_unchanged'] and replacement['source_data_untouched'])
        for relative,digest in validation['sha256'].items():
            check('PC validation matches current registry '+Path(relative).suffix,retained[Path(relative)]['sha256']==digest)
    if skyline_registry:
        check('PC Skyline registry scope',skyline_registry['source_platform']=='PC' and len(skyline_registry['files'])==2)
        catalog_files.update(Path(p) for p in skyline_registry['catalog_files'])
        for item in skyline_registry['files']:
            relative=Path(item['relative_path'])
            check('Skyline does not overwrite existing baseline '+relative.name,relative not in retained)
            retained[relative]=item
        skyline_root=RESOURCES/'pc-1.101.37119.18/maps/skyline'
        sv=json.loads((skyline_root/'exports/blend-validation-report.json').read_text('utf-8'))
        gv=json.loads((skyline_root/'exports/glb-validation-report.json').read_text('utf-8'))
        check('Skyline packed blend reopened and matrices evaluated',sv['blend_reopened'] and sv['no_external_file_dependencies']
              and sv['source_instances_checked']==sv['evaluated_instances_checked'])
        check('Skyline GLB source meshes and all placements verified',gv['glb_structure_verified'] and gv['no_external_file_dependencies']
              and gv['source_instances_checked']==sv['source_instances_checked'])
    for _,key,registry in light_map_registries:
        check('independent light map registry '+key,registry['source_platform']=='PC' and len(registry['files'])==2)
        catalog_files.update(Path(p) for p in registry['catalog_files'])
        for item in registry['files']:
            relative=Path(item['relative_path'])
            check('light map does not overwrite baseline '+relative.name,relative not in retained)
            retained[relative]=item
        model_root=RESOURCES/'pc-1.101.37119.18/maps'/key/'exports'
        bv=json.loads((model_root/'blend-validation-report.json').read_text(encoding='utf-8'))
        gv=json.loads((model_root/'glb-validation-report.json').read_text(encoding='utf-8'))
        check('light map packed geometry/matrices verified '+key,bv['blend_reopened'] and bv['no_external_file_dependencies']
              and gv['glb_structure_verified'] and gv['source_instances_checked']==bv['evaluated_instances_checked'])
    check('catalog matches inferred previews and independent PC models',
          {Path(entry['file']) for entry in catalog['models']}==catalog_files)
    actual={p.relative_to(PROJECT_ROOT) for suffix in ('*.blend','*.glb') for p in RESOURCES.rglob(suffix)}
    # Independent PC vehicle previews belong to another workflow. Do not
    # mistake those known outputs for stale map versions, or remove them.
    vehicle_exports=Path('resources/pc-1.101.37119.18/vehicles-and-game-ballistics/exports')
    independent_vehicles={p for p in actual if p.is_relative_to(vehicle_exports)}
    check('all original map pairs and optional PC pairs',actual-independent_vehicles==set(retained)
          and len(retained)==12+(2 if pc_registry else 0)+(2 if skyline_registry else 0)+2*len(light_map_registries))
    if independent_vehicles:
        print('NOTE independent vehicle previews preserved outside map audit: '+str(len(independent_vehicles)),flush=True)
    for relative,item in retained.items():
        path=PROJECT_ROOT/relative
        check('retained size '+path.name,path.stat().st_size==item['bytes'])
        with path.open('rb') as handle:digest=hashlib.file_digest(handle,'sha256').hexdigest()
        check('retained SHA256 '+path.name,digest==item['sha256'])
    for key in ('ember','derail','fault','colosseum'):
        validation=json.loads((RESOURCES/'retained-validation'/(key+'.json')).read_text(encoding='utf-8'))
        check('self-contained reopened preview '+key,validation['blend_reopened'] and
              validation['glb_reimported'] and validation['no_external_file_dependencies'])
        for relative,digest in validation['sha256'].items():
            check('reopen check matches current hash '+key+' '+Path(relative).suffix,
                  retained[Path(relative)]['sha256']==digest)
    report=json.loads((RESOURCES/'workspace-migration'/'organization-20261109.json').read_text(encoding='utf-8'))
    check('migration hash verification completed',report['ProtectedFilesUnchanged'] and report['DeletedFiles']==0)
    for item in report['ProtectedFiles']:
        p=RESOURCES/item['RelativePath']
        if p.relative_to(PROJECT_ROOT) in retired:
            check('historical model intentionally retired '+p.name,not p.exists())
            continue
        if Path(item['RelativePath']).as_posix()=='backup-20261109111225/com.tencent.tmgp.dfm.tar.bak' and not p.exists():
            # The user explicitly authorized retiring this mobile backup after
            # switching to PC resources. It was already absent when the new PC
            # scene was checked; neither this checker nor this extraction
            # deleted it. Keep all other baseline protections unchanged.
            absent_authorized_sources.append(p.relative_to(PROJECT_ROOT).as_posix())
            print('NOTE previously authorized mobile backup already absent; not deleted by this task: '+p.name,flush=True)
            continue
        check('protected size '+p.name,p.stat().st_size==item['Bytes'])
        if p.suffix in ('.blend','.glb'):
            with p.open('rb') as handle:digest=hashlib.file_digest(handle,'sha256').hexdigest()
            check('protected SHA256 '+p.name,digest.lower()==item['Sha256'].lower())
    for name in ['ground-scene-build-report.json','rock-replacement-build-report.json','rock-texture-preview-build-report.json']:
        data=json.loads((RESOURCES/'exports-cracked-source-materials'/name).read_text(encoding='utf-8'))
        hashes=data.get('protected_source_sha256',data.get('source_projects_sha256',{}))
        for label,digest in hashes.items():
            p=legacy_path(label)
            if p.relative_to(PROJECT_ROOT) in retired:
                check('historical build source intentionally retired '+p.name,not p.exists())
                continue
            check('historical source path '+p.name,p.is_file() and hashlib.file_digest(p.open('rb'),'sha256').hexdigest().lower()==digest.lower())
    print(json.dumps({'passed':len(checks),'python_scripts':len(files),'original_models_changed':False,
                      'previously_authorized_source_backups_already_absent':absent_authorized_sources},ensure_ascii=False),flush=True)


if __name__=='__main__':main()
