"""Independent source-chain/state/transform checks of supplemental PC structures.

Does not import extraction/inheritance implementation or modify source manifests.
Only derives selected transforms from the recorded original property provenance,
using SciPy Euler rotations, and verifies retained raw source and mesh buffers.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import struct
import sys

sys.dont_write_bytecode=True
import numpy as np
from scipy.spatial.transform import Rotation
from pc_audit_json_stream import records as json_records

ROOT=Path(__file__).resolve().parents[1]
RESOURCE=ROOT/'resources/pc-1.101.37119.18'
MAPS={'ascent':'ascension','flashpoint':'threshold','stormeye':'navalbattle-height','skyport':'skyline'}
SPEC=importlib.util.spec_from_file_location('incremental_qa',ROOT/'scripts/audit-blueprint-surface-update.py')
height_qa=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(height_qa)

def load(path):return json.loads(path.read_text('utf-8'))
def check(value,message):
    if not value:raise AssertionError(message)
def digest(path):
    with path.open('rb')as f:return hashlib.file_digest(f,'sha256').hexdigest()
def canonical(package):
    p=package['asset_path']
    return '/Game/'+p.split('/Content/',1)[1].rsplit('.',1)[0]

def audit(map_id):
    folder=RESOURCE/'maps'/MAPS[map_id]/'blueprint-supplement'
    source=folder/'source-data'
    assembly,meshes=load(source/'assembly-manifest.json'),load(source/'mesh-manifest.json')
    check(assembly['mapId']==map_id and meshes['mapId']==map_id,'Wrong map supplement')
    check(not assembly['failures']and not meshes['failures'],'Unresolved source geometry')
    needed={}
    def need(package,index):needed.setdefault(package.casefold(),set()).add(index)
    for item in assembly['instances']:
        actor_package='/Game/'+item['package'].split('/Content/',1)[1].rsplit('.',1)[0]
        need(actor_package,item['actor_export'])
        if item['component']is not None:need(actor_package,item['component'])
        need(item['mesh_reference_source']['package'],item['mesh_reference_source']['export'])
        for entry in item['actor_default_chain']+item['component_template_chain']:
            need(entry['package'],entry['export'])
        for node in item['parent_transform_chain']:
            for entry in node['effectiveTransformProperties'].values():need(entry['package'],entry['export'])
    packages={}
    original_base_entries=None
    aux_path=folder/'accepted-base-scene-packages.json'
    if aux_path.exists():
        aux=load(aux_path)
        check(aux['mapId']==map_id and aux['frozenManifestsUnchanged']is True,'Invalid auxiliary provenance declaration')
        check(aux['metadataSourceSha256']==digest(RESOURCE/'maps'/MAPS[map_id]/'scene-packages.json'),
            'Auxiliary metadata differs from retained original scene metadata')
        original_base_entries=load(RESOURCE/'maps'/MAPS[map_id]/'extraction-manifest.json')
    for name in ('scene-packages.json','blueprint-packages.json','accepted-base-scene-packages.json'):
        if not (folder/name).exists():continue
        for p in json_records(folder/name,'packages'):
            key=canonical(p).casefold()
            if key not in needed:continue
            if name=='accepted-base-scene-packages.json':
                for suffix,field in (('.umap','source_header_sha256'),('.uexp','source_body_sha256')):
                    source_path=p['asset_path'].rsplit('.',1)[0]+suffix
                    entry=original_base_entries[source_path.casefold()]
                    recovered=next(v for v in aux['recoveredFiles']if v['path']==source_path)
                    check(entry['sha256']==recovered['sha256']==recovered['retainedOriginalSha256'],
                        'Restored source does not match original extraction SHA')
                    p[field]=entry['sha256']
            selected=[None]*len(p['exports'])
            for i in needed[key]:selected[i-1]=p['exports'][i-1]
            packages[key]={k:v for k,v in p.items()if k in ('asset_path','header_file','export_file',
                'source_header_sha256','source_body_sha256','property_failures','header_size')}
            packages[key]['exports']=selected
    raw_verified={}
    def package(name):
        key=name.casefold()
        check(key in packages,'Missing provenance package: '+name)
        p=packages[key]
        if key not in raw_verified:
            files=[]
            for field,hash_field in (('header_file','source_header_sha256'),('export_file','source_body_sha256')):
                raw=(folder/p[field]).resolve()
                check(raw.is_relative_to(folder),'Unsafe raw provenance path')
                check(raw.is_file(),'Required source cache was removed: '+str(raw))
                check(digest(raw)==p[hash_field],'Original package SHA changed: '+name)
                files.append(dict(file=str(raw),sha256=p[hash_field]))
            raw_verified[key]=dict(asset=name,files=files)
        return p
    def tag(evidence):
        p=package(evidence['package'])
        i=evidence['export']
        check(1<=i<=len(p['exports']),'Invalid provenance export')
        check(not any(f.get('export')==i and f.get('field')=='property_tags'for f in p.get('property_failures',[])),
            'Relevant source export property tags failed to decode')
        e=p['exports'][i-1]
        matches=[t for t in e.get('properties',[])if t['name']==evidence['property']]
        check(len(matches)==1,'Provenance property ambiguous/absent: '+str(evidence))
        return matches[0]
    def chain_props(chain):
        values={}
        for record in chain:
            p=package(record['package'])
            check(1<=record['export']<=len(p['exports']),'Bad template chain export')
            check(not any(f.get('export')==record['export']and f.get('field')=='property_tags'
                for f in p.get('property_failures',[])),'Relevant template/actor source properties failed to decode')
            values.update({t['name']:t for t in p['exports'][record['export']-1].get('properties',[])})
        return values
    def ref_name(value):
        if not isinstance(value,str)or value=='None':return None
        return value.rsplit('.',1)[-1]
    def placement_identity(item):
        matrix=np.round(np.asarray(item['matrix_blender'],dtype='<f8'),5)
        matrix[matrix==0]=0
        return hashlib.sha256(item['asset'].casefold().encode()+matrix.tobytes()).digest()
    old={placement_identity(v)for v in json_records(RESOURCE/'maps'/MAPS[map_id]/'source-data/assembly-manifest.json','instances')}
    by_id={m['id']:m for m in meshes['meshes']}
    mesh_checks={};checks=[];flags=[]
    for item in assembly['instances']:
        p=package('/Game/'+item['package'].split('/Content/',1)[1].rsplit('.',1)[0])
        actor=p['exports'][item['actor_export']-1]
        check(actor['name']==item['actor'],'Placed actor provenance changed')
        actor_values=chain_props(item['actor_default_chain'])
        component_values=chain_props(item['component_template_chain'])
        mesh_tag=tag(item['mesh_reference_source'])
        check(str(mesh_tag['value']).split('.',1)[0]==item['asset'],'Effective mesh source mismatch')
        # A primary claim is independently checked against actor property refs.
        primary_fields={key:t['value']for key,t in actor_values.items()
            if key in ('RootComponent','StaticMeshComponent','DestructibleStaticMeshComponent','BatchSMC','StaticMesh','Mesh')
            and t['type']=='ObjectProperty'}
        primary=any(ref_name(value)==item['component_name']for value in primary_fields.values())
        check(not item['state_basis']['primaryComponent']or primary,'Unsupported primary-component state claim')
        check(not any(actor_values.get(k,{}).get('value')is True for k in ('bHidden','bHiddenInGame')),
            'Accepted effective hidden actor')
        check(component_values.get('bVisible',{}).get('value')is not False
            and component_values.get('bHiddenInGame',{}).get('value')is not True,'Accepted effective hidden component')
        # Confirm all effective non-native transform fields by recorded original
        # property values, without calling ActorComponents.matrix or ue_rotation.
        matrix=np.eye(4)
        parent_name=None
        parent_object=None
        chain_checks=[]
        for node in item['parent_transform_chain']:
            values={key:tag(evidence)['value']for key,evidence in node['effectiveTransformProperties'].items()}
            location=np.asarray(values.get('RelativeLocation',[0,0,0]),float)
            pitch,yaw,roll=values.get('RelativeRotation',[0,0,0])
            scale=np.asarray(values.get('RelativeScale3D',[1,1,1]),float)
            rotation=Rotation.from_euler('ZYX',[yaw,-pitch,-roll],degrees=True).as_matrix()
            local=np.eye(4);local[:3,:3]=rotation@np.diag(scale);local[:3,3]=location
            if parent_name is not None:
                check(ref_name(values.get('AttachParent'))==parent_name,
                    'Claimed transform chain has no matching source AttachParent')
                reference=str(values.get('AttachParent')).replace(':PersistentLevel.','.PersistentLevel.')
                if '.PersistentLevel.'in reference:
                    expected_parent=str(parent_object).replace(':PersistentLevel.','.PersistentLevel.')
                    check('.PersistentLevel.'in expected_parent and reference.split('.PersistentLevel.',1)[1]
                        ==expected_parent.split('.PersistentLevel.',1)[1],
                        'External actual actor parent was incorrectly resolved only by component name')
            matrix=matrix@local
            parent_name=node['component']
            parent_object=node['object']
            chain_checks.append(dict(component=parent_name,sourceObject=parent_object,sourceProperties=values,
                independentlyComputedLocalMatrixUEcm=local.tolist()))
        check(parent_name==item['component_name'],'Transform chain does not end at accepted component')
        native_proof=None
        if item['is_native_instance']:
            native=item['native_instance_check']
            check(native is not None and native['stride']==64,'Unsupported native instance source')
            check(item['component']is not None,'Inherited CDO native arrays require a separately identified original source export')
            export=p['exports'][item['component']-1]
            body=(folder/p['export_file']).read_bytes()
            offset=native['native_matrix_array_offset']
            stride,count=struct.unpack_from('<ii',body,offset)
            end=export['serial_offset']-p['header_size']+export['serial_size']
            check(stride==64 and count==native['instance_count']and 0<=item['instance']<count
                and offset>=export['native_offset']and offset+8+count*64<=end,'Native matrix array layout/bounds mismatch')
            guid=[t for t in export.get('properties',[])if t['name']=='PerInstanceBuildDataIds']
            if guid:
                actual_guid=struct.unpack_from('<i',body,guid[0]['data_offset'])[0]
                check(actual_guid==native['per_instance_guid_count'],'Native instance GUID count mismatch')
                check(actual_guid==count*native.get('serialized_guid_to_matrix_count_ratio',1),'Native GUID-to-instance count ratio mismatch')
            local=np.frombuffer(body,'<f4',16,offset+8+item['instance']*64).reshape(4,4).T.astype(float)
            check(np.isfinite(local).all()and np.allclose(local[3],[0,0,0,1],atol=1e-8),'Nonaffine native transform')
            check(abs(np.linalg.det(local[:3,:3]))>1e-10,'Singular native transform')
            matrix=matrix@local
            native_proof=dict(sourcePackage=item['package'],componentExport=item['component'],arrayOffset=offset,
                strideBytes=stride,arrayCount=count,instance=item['instance'],independentMatrixUEcm=local.tolist(),
                verifiedAgainstSerializedExportBounds=True,sourceBodySha256=digest(folder/p['export_file']))
        convert=np.diag([.01,-.01,.01,1])
        expected=convert@matrix@np.linalg.inv(convert)
        actual=np.asarray(item['matrix_blender'],float)
        error=float(np.max(np.abs(expected-actual)))
        check(error<1e-8,'Independent source transform mismatch: '+item['id'])
        check(placement_identity(item)not in old,'Exact duplicate of base placement')
        damage_tokens=re.search(r'Broken|Destroyed|Damage|_Section\d|_Sec\d|EdgeModel|/BreakableBake/',
            item['actor']+' '+actor['class']+' '+item['asset'],re.I)
        selectors={key:t.get('value')for key,t in actor_values.items()
            if re.search(r'Initial|InitState|Default.*State|Start.*(Broken|Destroy)|DamageState|DestructibleState',key,re.I)}
        if damage_tokens:
            flags.append(dict(instanceId=item['id'],category='damage-name-state-pending',
                reason='Name is not sufficient to select intact or broken state',actor=item['actor'],asset=item['asset']))
        if item['mesh_id']not in mesh_checks:
            mesh_checks[item['mesh_id']]=height_qa.source_buffer_check(source,by_id[item['mesh_id']])
        checks.append(dict(instanceId=item['id'],actor=item['actor'],actorClass=actor['class'],sourcePackage=item['package'],
            asset=item['asset'],meshReference=item['mesh_reference_source'],primaryComponentProven=primary,
            effectiveActorPrimaryProperties=primary_fields,noEffectiveHiddenFlag=True,
            initialStateSelectorsObserved=selectors,transformMaxAbsoluteError=error,
            independentWorldMatrixBlender=expected.tolist(),transformSourceChain=chain_checks,
            nativeInstanceProof=native_proof,
            stateInterpretation='Serialized default primary static shell without effective hidden flags; runtime undamaged state is not proven.',
            exactAssetAndTransformAbsentFromOldAssembly=True))
    pending=load(folder/'scene-component-audit.json')
    reasons={}
    for r in pending['records']:
        if r['decision']=='pending_review':reasons[r['reason']]=reasons.get(r['reason'],0)+1
    report=dict(mapId=map_id,date='2026-11-12',status='pass'if not flags else'pending-review',
        sourcesReadOnly=True,extractorAndInheritanceCodeImported=False,generatorOrRasterizerImported=False,
        originalPCPackageBuffersVerified=list(raw_verified.values()),highestOriginalMeshBufferChecks=list(mesh_checks.values()),
        checkedInstances=checks,stateOrNativeInstanceReviewFlags=flags,pendingExtractorCategories=reasons,
        sourceManifestSHA256=dict(assembly=digest(source/'assembly-manifest.json'),meshes=digest(source/'mesh-manifest.json')),
        limits=['No dynamic state activation, construction script or online collision guarantee.',
            'No absence of hidden flags is promoted to a proof of live undamaged state.',
            'Unknown ChildActor/Skeletal/GeometryCollection/LevelInstance and conditional layers remain disclosed.',
            'Geometric non-identity does not prove absence of differently batched overlapping representations.'])
    output=RESOURCE/'map-audits-20261112/independent-scene-review'/(map_id+'-supplement-state-validation.json')
    output.write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')
    print('SUPPLEMENT_SOURCE_QA',map_id,report['status'],'instances',len(checks),'flags',len(flags),str(output),flush=True)
    return report

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map',choices=MAPS,required=True)
    args=parser.parse_args()
    report=audit(args.map)
    raise SystemExit(0 if report['status']=='pass'else 1)

