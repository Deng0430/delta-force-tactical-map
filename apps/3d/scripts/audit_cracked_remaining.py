"""Read-only completeness inventory: imported batches vs remaining resource refs."""
import collections
import json
from pathlib import Path

from assemble_cracked_buildings import runtime_path,instance_matrices

BASE=Path(__file__).resolve().parents[1]
RAW=BASE/'resources'/'backup-20261109111225'/'plain-chunk82'
OUT=BASE/'resources'/'exports-cracked-detailed-v2'


def main():
    manifest=json.loads((OUT/'assembly-manifest.json').read_text())
    packages=json.loads((RAW/'package-metadata.json').read_text())['packages']
    installed={(r['package_record'],r['component_export_index']) for r in manifest['instances']}
    rows=collections.defaultdict(list)
    errors=[]
    data_cache={}
    foliage_classes=collections.Counter()
    for package in packages:
        path=runtime_path(package)
        is_base=path and path.startswith('/Game/Maps/BuildMaps/Cracked/Runtime/')
        is_warehouse=path and path.startswith('/Game/Maps/BuildMaps/Cracked_Warehouse/Runtime/')
        for index,export in enumerate(package['exports'],1):
            props={p['name']:p.get('value') for p in export.get('properties',[])}
            ref=props.get('StaticMesh','').split('.')[0]
            if 'FoliageAssetsStreamer' in export['class']:
                foliage_classes[export['class']]+=1
            if not ref:
                continue
            category=None
            if (package['record'],index) in installed:
                category='imported_near_geometry'
            elif (is_base or is_warehouse) and 'SM_BatchH0_' in ref:
                a=manifest['associations'].get(ref)
                if not a:
                    category='unmapped_H0_in_target_scene'
                elif a['category']=='nature_kept_as_hlod':
                    category='fine_rocks_not_imported'
                elif a['category']=='texture_decal_not_white_geometry':
                    category='batch_texture_decals_not_imported'
                else:
                    category='eligible_architecture_missing'
            elif (is_base or is_warehouse) and '/Environment/' in ref:
                category='standalone_environment_components_unmapped'
            elif '/Game/PCG/Cracked/Road/Meshes/' in ref:
                category='road_decals_not_imported' if 'decal' in ref.lower() else 'road_surface_meshes_not_imported'
            elif '/Game/PCG/Cracked/LandscapeDecal/' in ref or '/Terrain/Decal/' in ref:
                category='terrain_or_marking_decals_not_imported'
            elif 'SM_BatchH0_' in ref and any(s in ref for s in ('/Cracked_Breakthrough/','/Cracked_TacticalConquest/')):
                category='mode_variant_near_geometry_not_imported'
            elif '/DesBatch/' in ref or 'Warehouse_01_Broken_' in ref:
                category='destruction_state_geometry_not_imported'
            elif 'SM_BatchH1_' in ref or 'SM_BatchH2_' in ref or '/Runtime/HLOD/' in ref:
                category='alternate_lod_not_counted_as_missing_fine_mesh'
            elif is_base or is_warehouse:
                category='other_staticmesh_reference_unresolved'
            if not category:
                continue
            count=1
            instance_verified=False
            if 'Instanced' in export['class'] and category in ('fine_rocks_not_imported','batch_texture_decals_not_imported','standalone_environment_components_unmapped','mode_variant_near_geometry_not_imported'):
                try:
                    if package['record'] not in data_cache:
                        data_cache[package['record']]=(RAW/package['export_source']).read_bytes()
                    matrices,check=instance_matrices(package,export,data_cache[package['record']])
                    count=len(matrices)
                    instance_verified=True
                except ValueError as error:
                    count=None
                    errors.append({'category':category,'record':package['record'],'component':index,'error':str(error)})
            rows[category].append({'asset':ref,'package_record':package['record'],'component_export_index':index,
                                   'instance_count':count,'native_instance_count_verified':instance_verified})
    summaries={k:{'unique_resource_references':len({r['asset'] for r in v}),'components':len(v),
                  'instances_or_static_components':sum(r['instance_count'] or 0 for r in v),
                  'unknown_instance_count_components':sum(r['instance_count'] is None for r in v),
                  'examples':list(dict.fromkeys(r['asset'].rsplit('/',1)[-1] for r in v))[:5]}
               for k,v in rows.items()}
    # Imported instances are already deduplicated and exactly counted elsewhere.
    summaries['imported_near_geometry']['instances_or_static_components']=len(manifest['instances'])
    result={'summary':summaries,'references':dict(rows),'count_errors':errors,
            'foliage_streamers_not_parsed':sum(foliage_classes.values()),
            'all_game_resources_imported':False,'encrypted_payloads_not_examined':True,
            'scope':'Plaintext package references in available Cracked resources; lower LODs are not separate missing assets. Unidentified buffers and encrypted asset headers prevent a whole-game completeness claim.'}
    (OUT/'remaining-resource-audit.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps({'summary':summaries,'count_errors':errors,'foliage_streamers_not_parsed':sum(foliage_classes.values())},indent=2),flush=True)


if __name__=='__main__':
    main()
