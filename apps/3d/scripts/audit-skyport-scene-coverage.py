"""Bounded-memory inventory of existing Skyline static layers, not a full-map claim."""
import collections
import gzip
import hashlib
import json
from pathlib import Path
import sys
sys.dont_write_bytecode=True
from pc_audit_json_stream import records

ROOT=Path(__file__).resolve().parents[1]
RESOURCE=ROOT/'resources/pc-1.101.37119.18'
BASE=RESOURCE/'maps/skyline'
OUTPUT=RESOURCE/'map-audits-20261112/independent-scene-review'
def digest(p):
    with p.open('rb')as f:return hashlib.file_digest(f,'sha256').hexdigest()
def load(p):return json.loads(p.read_text('utf-8'))

def main():
    classes=collections.Counter();groups=collections.Counter();special=collections.Counter()
    examples=collections.defaultdict(list);selected=set();property_failures=[];count=0
    for p in records(BASE/'scene-packages.json','packages'):
        count+=1;selected.add(p['asset_path'])
        rel=p['asset_path'].split('/Runtime/',1)[1]
        groups[rel.split('/')[0]]+=1
        property_failures.extend(p.get('property_failures',[]))
        for i,e in enumerate(p['exports'],1):
            classes[e['class']]+=1
            category=next((kind for kind in ('Skeletal','GeometryCollection','LevelInstance','ChildActor')if kind in e['class']),None)
            if not category:continue
            special[category]+=1
            if len(examples[category])<30:
                owner=p['exports'][e['outer']-1]if e.get('outer',0)>0 else None
                examples[category].append(dict(package=p['asset_path'],export=i,name=e['name'],sourceClass=e['class'],
                    ownerName=owner['name']if owner else None,ownerClass=owner['class']if owner else None,
                    template=e.get('template'),sourceProperties={t['name']:t.get('value')for t in e.get('properties',[])
                        if t['name']in ('SkeletalMesh','StaticMesh','ChildActorClass','bHidden','bHiddenInGame','bVisible','AttachParent')}))
    instance_count=0;roles=collections.Counter();assembly_groups=collections.Counter();far=[]
    for item in records(BASE/'source-data/assembly-manifest.json','instances'):
        instance_count+=1;roles[item['render_role']]+=1;assembly_groups[item['scene_group']]+=1
        if item['render_role']=='far_lod_reference':
            far.append({key:item[key]for key in ('id','asset','package','component','world_bounds')})
    indices=sorted((RESOURCE/'named-commander-resources/indexes').glob('*.json.gz'))+sorted((RESOURCE/'map-index-extension-20261112/indexes').glob('*.json.gz'))
    catalog={}
    prefixes=['../../../DeltaForce/Content/Maps/BuildMaps_HD/Skyline/','../../../DeltaForce/Content/Maps/Skyline/']
    for file in indices:
        idx=json.loads(gzip.decompress(file.read_bytes()))
        for e in idx['matches']:
            p=e['path']
            if not p.endswith('.umap'):continue
            prefix=next((x for x in prefixes if p.startswith(x)),None)
            if not prefix:continue
            rel=p[len(prefix):].split('/')
            group='BuildMaps_HD/Runtime/'+rel[1]if rel[0]=='Runtime'else'World/'+'/'.join(rel[:-1])
            catalog[p]=group
    omitted=collections.Counter(group for p,group in catalog.items()if p not in selected)
    extra=load(BASE/'blueprint-supplement/scene-component-audit.json')
    pending=collections.Counter(r['reason']for r in extra['records']if r['decision']=='pending_review')
    report=dict(date='2026-11-12',sourceReadOnly=True,sourceArtWorld='Skyline',
        gameplayIdentity='Dday_Breakthrough / application skyport; independently registered P0; see skyport-dataset-identity-independent.json',
        baselinePackages=count,baselineGroups=dict(groups),baselineExportClasses=dict(classes),
        baselinePropertyDecodeFailures=property_failures,baselineInstances=instance_count,baselineRenderRoles=dict(roles),
        baselineAssemblyGroups=dict(assembly_groups),baselineNonStaticCategories=dict(special),baselineNonStaticExamples=dict(examples),
        legacyFarLodReferencesRequiringDuplicateProof=far,
        uniqueIndexedPrimaryWorldUmapPaths=len(catalog),notInBaselineGroups=dict(omitted),
        supplementalCurrentDecisionCounts=extra['decisions'],supplementalPendingReasons=dict(pending),
        sourceHashes=dict(scene=digest(BASE/'scene-packages.json'),assembly=digest(BASE/'source-data/assembly-manifest.json')),
        limits=['All counts refer to retained metadata/index paths, not visible or concurrently active buildings.',
            'Historical model-script Chinese labels are not used as identity evidence.',
            'Dday native references establish art reuse, not simultaneous activation of all Skyline layers or events.',
            'Implicit Blueprint/default/inherited meshes were absent from the original explicit StaticMesh assembly pathway.',
            'Conditional before/after events, construction, Skeletal/GeometryCollection/LevelInstance/ChildActor remain independent state pathways.',
            'Legacy MergedAssets far-LOD roles were inferred from paths, not proven universally duplicate.',
            'Static height candidates do not certify collision, walkability, line of sight, Android parity or live undamaged state.'])
    OUTPUT.mkdir(parents=True,exist_ok=True)
    target=OUTPUT/'skyport-baseline-scene-coverage.json'
    target.write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')
    print('SKYPORT_BASELINE_REVIEW','packages',count,'instances',instance_count,'nonStatic',dict(special),
        'omittedCatalog',sum(omitted.values()),'pending',dict(pending),str(target),flush=True)
if __name__=='__main__':main()

