"""Recover verified initial static structure subobjects omitted by map batching.

All inputs are the installed PC resources; all new files stay in each map's
blueprint-supplement directory. Original extraction and source manifests are not
rewritten. Conditional/damage/collision representations are reported, not unioned.
"""
import argparse
import collections
import copy
import gzip
import hashlib
import json
from pathlib import Path
import re
import struct
import sys
import os

sys.dont_write_bytecode=True
import numpy as np

import extract_pc_trench as ext
from pc_blueprint_inheritance import BlueprintRegistry,DecodedPackage,ActorComponents,ResolutionError,resolver_from_metadata
from probe_static_mesh_buffers import SIGNATURE,read_buffer
from read_plain_unreal_packages import read_package,read_properties
from recover_pc_commander_config import PcTableDecoder
from pc_unreal_values import Values
from prepare_pc_trench import extra_vertex_data,pc_instance_matrices

ROOT=Path(__file__).resolve().parents[1]
RES=ROOT/'resources/pc-1.101.37119.18'
MAPS={'ascent':('ascension','Iceland','攀升'),
      'flashpoint':('threshold','Gibraltar','临界点'),
      'stormeye':('navalbattle-height','NavalBattle','风暴眼'),
      'skyport':('skyline','Skyline','天际港')}
STRUCTURE=re.compile(r'building|bridge|warehouse|factory|house|roof|shelter|bunker|hangar|silo|door.*frame|blockhouse|watchtower',re.I)
DECORATIVE=re.compile(r'/props/|/branding/|/light|electricbox|airoutlet|/foliage/|/vegetation/|/fog|decal|'
                      r'railing|handrail|signboard|door_frame|extinguisher|window|/far/',re.I)
BAD_ASSET=re.compile(r'Physics|Collision|NavCollision|Occluder|'
                    r'Broken|_Destroyed|_Damage|_Section\d|_Sec\d|EdgeModel|/BreakableBake/',re.I)
PRIMARY_PROPERTIES=('RootComponent','StaticMeshComponent','DestructibleStaticMeshComponent','BatchSMC','StaticMesh','Mesh')
MESH_CLASSES={'/Script/Engine.StaticMeshComponent','/Script/Engine.InstancedStaticMeshComponent',
              '/Script/Engine.HierarchicalInstancedStaticMeshComponent','/Script/DFMGameplay.DFMDesStaticMeshComponent'}
CONDITIONAL=re.compile(r'/FortifyInteractor/|/DynamicRequest/|/Request/|/ClientConfig/|/GenericConfig/|'
                       r'/Cutscene/|/LightMapBakeLevel/|/Decorations_SQ/|/Decorations_SSQ/',re.I)
UNSUPPORTED_CLASSES=re.compile(r'SkeletalMesh|GeometryCollection|LevelInstance|ChildActorComponent',re.I)


def save(path,value):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')


def sha(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()


class SourceAssets(ext.Assets):
    def __init__(self,output,max_bytes):
        ext.OUT=output
        output.mkdir(parents=True,exist_ok=True)
        super().__init__()
        self.files+=sorted((RES/'map-index-extension-20261112/indexes').glob('*.json.gz'))
        if len(self.files)!=242:raise ValueError('Expected the 242 independently validated current indexes')
        self.output=output;self.maximum=max_bytes;self.new_bytes=0
        self.missing_entries=set()

    def catalog(self,world):
        # One pass seeds all Blueprint entries so recursive superclass/default
        # lookup does not rescan every Pak index for every component.
        map_token=('/maps/'+world+'/').casefold()
        for file in self.files:
            with gzip.open(file,'rt',encoding='utf-8') as f:index=json.load(f)
            for entry in index['matches']:
                key=entry['path'].casefold()
                if '/content/blueprints/' not in key and map_token not in key:continue
                previous=self.entries.get(key)
                if previous is None or ext.priority(index['pak'])>ext.priority(previous['pak']):
                    self.entries[key]=dict(entry,pak=index['pak'])
                    self.paks[index['pak']]={k:v for k,v in index.items() if k!='matches'}
        return sorted(e['path'] for e in self.entries.values() if map_token in e['path'].casefold()
                      and e['path'].endswith('.umap'))

    def entry(self,path):
        if path.casefold() in self.missing_entries:raise ResolutionError('Package is absent from installed verified indexes: '+path)
        if path.casefold() not in self.entries:self.lookup(wanted=[path])
        if path.casefold() not in self.entries:
            self.missing_entries.add(path.casefold())
            raise ResolutionError('Package is absent from installed verified indexes: '+path)
        return self.entries[path.casefold()]

    def extract(self,entry):
        identity=entry['path'].casefold();old=self.manifest.get(identity);expected=None
        if old and not (self.output/old['file']).exists():
            if not old.get('reextractable_after_validated_cache_cleanup') or not old['file'].startswith('raw/'):
                raise ValueError('Missing retained supplement asset is not marked safely re-extractable')
            expected=old['sha256'];self.manifest.pop(identity)
        if identity not in self.manifest:
            self.new_bytes+=entry['unpacked_bytes']
            if self.new_bytes>self.maximum:raise ValueError('Supplement raw extraction exceeds explicit bounded budget')
        # A stopped diagnostic run can leave a verified cache file before its
        # manifest checkpoint. Revalidate it from Pak bytes, never blindly adopt
        # or overwrite unknown local content.
        token=hashlib.sha256(entry['path'].rsplit('.',1)[0].casefold().encode()).hexdigest()[:20]
        target=self.output/'raw'/token/('asset'+Path(entry['path']).suffix)
        interrupted=None
        if identity not in self.manifest and target.exists():
            interrupted=target.with_name(target.name+'.interrupted-cache')
            if interrupted.exists():raise ValueError('Unresolved interrupted cache already exists')
            os.replace(target,interrupted)
        try:
            path=super().extract(entry)
            if interrupted is not None:
                if sha(interrupted)!=sha(path):raise ValueError('Interrupted cache differs from independently verified Pak source')
                interrupted.unlink()
        except Exception:
            if interrupted is not None and not target.exists():os.replace(interrupted,target)
            raise
        if expected and self.manifest[identity]['sha256']!=expected:raise ValueError('Re-extracted supplement source changed')
        return path


class StructureRecovery:
    def __init__(self,map_id,max_raw_mb):
        self.map_id=map_id
        key,self.world,self.name=MAPS[map_id]
        self.base=RES/'maps'/key
        self.output=self.base/'blueprint-supplement'
        self.source=self.output/'source-data'
        self.assets=SourceAssets(self.output,max_raw_mb*1024**2)
        self.registry=BlueprintRegistry(self.load_package)
        self.audit=[];self.accepted=[];self.scene_packages=[];self.package_failures=[]
        audit_cache=RES/'map-audits-20261112/pc/extraction-manifest.json'
        self.audit_cache=json.loads(audit_cache.read_text('utf-8')) if audit_cache.exists() else {}
        self.baseline=json.loads((self.base/'source-data/assembly-manifest.json').read_text('utf-8'))
        self.seen={(i['asset'].casefold(),tuple(np.round(np.asarray(i['matrix_blender']).ravel(),5)))
                   for i in self.baseline['instances']}

    def load_package(self,asset,suffix='.uasset'):
        path=ext.source_path(asset)
        header=self.assets.extract(self.assets.entry(path+suffix))
        payload=self.assets.extract(self.assets.entry(path+'.uexp'))
        h,b=header.read_bytes(),payload.read_bytes()
        p,fname,resolve=read_package(h)
        expected=max(e['serial_offset']+e['serial_size'] for e in p['exports'])-len(h)+4
        if len(b)!=expected or not b.endswith(bytes.fromhex('c1832a9e')):raise ResolutionError('Package body/header bounds mismatch')
        decoder=PcTableDecoder(p,b,fname,resolve);fallback=Values(b,fname,resolve)
        failed=[]
        for i,export in enumerate(p['exports'],1):
            start=export['serial_offset']-len(h)
            try:tags,stop=read_properties(b,start,start+export['serial_size'],fname,resolve)
            except Exception as error:
                failed.append(dict(export=i,field='property_tags',error=str(error)));tags=[];stop=start
            export.update(properties=tags,native_offset=stop)
            for tag in tags:
                if tag['name'] in ('OverrideMaterials','Tags'):
                    try:tag['value']=decoder.value(tag,0)
                    except Exception:
                        value=fallback.value(tag)
                        if isinstance(value,dict) and 'unparsed' in value:failed.append(dict(export=i,field=tag['name']))
                        else:tag['value']=value
        p.update(asset_path=path+suffix,header_file=header.relative_to(self.output).as_posix(),
                 export_file=payload.relative_to(self.output).as_posix(),verified_export_pair=True,
                 property_failures=failed,source_header_sha256=hashlib.sha256(h).hexdigest(),
                 source_body_sha256=hashlib.sha256(b).hexdigest())
        if failed:self.package_failures.extend(dict(package=asset,**f) for f in failed)
        return DecodedPackage(asset,p,resolve,b)

    def audit_record(self,package,index,decision,reason,**extra):
        export=package.exports[index-1]
        record=dict(package=package.package['asset_path'],export=index,name=export['name'],
                    source_class=export['class'],decision=decision,reason=reason,**extra)
        self.audit.append(record)
        return record

    @staticmethod
    def hidden(props,actor=False):
        return any(k in props and props[k].value is True for k in (('bHidden','bHiddenInGame') if actor else ('bHiddenInGame',))) or (
            not actor and 'bVisible' in props and props['bVisible'].value is False)

    def inspect_actor(self,package,actor_index):
        actor=package.exports[actor_index-1]
        if re.search(r'Broken|_Destroyed|_Damage(?:d|State)?',actor['class']+' '+actor['name'],re.I):
            if STRUCTURE.search(actor['class']+' '+actor['name']):
                self.audit_record(package,actor_index,'pending_review','Source actor explicitly names a broken/damaged state; not accepted as an intact shell')
            return
        if not STRUCTURE.search(actor['class']) and re.search(r'Lighting|Lensflare|StreetLamp|/EFX/|/FX/|Fog|Weather|NetWorkedFX',actor['class'],re.I):
            self.audit_record(package,actor_index,'excluded','Lighting/effect actor is not a structural shell');return
        try:graph=ActorComponents(self.registry,package,actor_index)
        except Exception as error:
            self.audit_record(package,actor_index,'pending_review','Unresolved Blueprint/default actor graph',error=str(error));return
        if self.hidden(graph.actor_properties,True):
            self.audit_record(package,actor_index,'excluded','Explicit initial hidden actor');return
        # Only positive, explicit initial damage flags are decisive. Unknown
        # state selectors remain pending rather than being silently interpreted.
        state_selectors={k:v.value for k,v in graph.actor_properties.items()
                         if re.search(r'Initial.*(State|Damage|Destroy|Broken)|Start.*(Broken|Destroyed)',k,re.I)}
        if any(value not in (False,0,None,'None') for value in state_selectors.values()):
            self.audit_record(package,actor_index,'pending_review','Nondefault/unknown initial state selector',stateSelectors=state_selectors);return
        try:primary=graph.primary_names()
        except Exception as error:
            self.audit_record(package,actor_index,'pending_review','Unresolved primary component link',error=str(error));return
        for name,node in list(graph.nodes.items()):
            export=node['export'];props=node['properties'];index=node['index']
            if export['class'] not in MESH_CLASSES:
                if UNSUPPORTED_CLASSES.search(export['class']):
                    self.audit_record(package,actor_index,'pending_review','Non-static/runtime component is not flattened into a static shell',
                                      component=name,componentClass=export['class'])
                continue
            mesh=props.get('StaticMesh')
            if mesh is None:continue
            reference=mesh.value
            if not reference or reference=='None':
                self.audit_record(package,actor_index,'excluded','Explicit/effective null mesh overrides defaults',component=name);continue
            reference=reference.split('.',1)[0]
            if not reference.startswith('/Game/'):continue
            structural=STRUCTURE.search(reference) or STRUCTURE.search(actor['class'])
            if not structural or DECORATIVE.search(reference):continue
            if re.search(r'_edge(?:_|\.|$)',reference,re.I):
                self.audit_record(package,actor_index,'pending_review','Separate edge-state mesh requires explicit initial visibility/state linkage',component=name,asset=reference);continue
            if self.hidden(props):
                self.audit_record(package,actor_index,'excluded','Explicit/effective hidden render component',component=name,asset=reference);continue
            destructible='/Destructible/' in actor['class'] or 'DFMDes' in export['class']
            if destructible and name not in primary:
                self.audit_record(package,actor_index,'excluded','Nonprimary damage section/edge/alternative state',component=name,asset=reference);continue
            if BAD_ASSET.search(reference):
                self.audit_record(package,actor_index,'excluded','Damage section, collision or proxy representation',component=name,asset=reference);continue
            if re.search(r'/HLOD/|/MergedAssets/|/Imposter/',reference,re.I):
                self.audit_record(package,actor_index,'pending_review','Merged/far representation requires geometry-level overlap proof; not assumed to be a duplicate',component=name,asset=reference);continue
            if 'StaticMeshActor' not in actor['class'] and not actor['class'].startswith(('/Game/BluePrints/','/Script/OpenWorldStreaming.')):
                self.audit_record(package,actor_index,'pending_review','Custom construction/runtime actor requires a state-specific review',component=name,asset=reference);continue
            try:
                transform,parent_chain=graph.matrix(name)
                if 'Instanced' in export['class']:
                    local,native_check=pc_instance_matrices(node['package'].package,export,node['package'].body)
                    if not node['actual']:
                        native_check=dict(native_check,instanceMatricesSource='inherited CDO component data')
                else:local=[np.eye(4)];native_check=None
                materials=graph.effective_materials(name)
            except Exception as error:
                self.audit_record(package,actor_index,'pending_review','Unresolved native instance or component transform',component=name,asset=reference,error=str(error));continue
            for instance_index,local_matrix in enumerate(local):
                convert=np.diag([.01,-.01,.01,1])
                matrix=convert@transform@local_matrix@np.linalg.inv(convert)
                identity=(reference.casefold(),tuple(np.round(matrix.ravel(),5)))
                if identity in self.seen:
                    self.audit_record(package,actor_index,'duplicate','Exact same source asset and full placed transform already present',component=name,asset=reference);continue
                self.seen.add(identity)
                package_id=hashlib.sha256(package.asset.casefold().encode()).hexdigest()[:16]
                actor_tags=graph.actor_properties.get('Tags')
                candidate=dict(id=f'{package_id}_A{actor_index}_{name}_I{instance_index}',asset=reference,
                    mesh_id=hashlib.sha256(reference.casefold().encode()).hexdigest()[:20],
                    package=package.package['asset_path'],component=node['index'] if node['actual'] else None,
                    component_name=name,actor=actor['name'],actor_export=actor_index,instance=instance_index,
                    is_native_instance='Instanced' in export['class'],matrix_blender=matrix.tolist(),
                    scene_group='verified_blueprint_initial_structure',render_role='source_geometry',
                    source_material_overrides=materials,mesh_reference_source=mesh.evidence(),
                    component_template_chain=node['chain'],parent_transform_chain=parent_chain,
                    actor_default_chain=graph.actor_chain,actor_tags=actor_tags.value if actor_tags else [],
                    native_instance_check=native_check,state_basis=dict(
                        primaryComponent=name in primary,destructibleActor=destructible,
                        initialState='original default primary static render mesh; no broken/edge state union',
                        visibility='effective component and actor properties, instance overrides win',
                        initialStateSelectors=state_selectors,runtimeCollisionOrDestructionVerified=False))
                self.accepted.append(candidate)
                self.audit_record(package,actor_index,'accepted','Verified visible initial structural component, not already in base',
                    component=name,asset=reference,instance=instance_index,meshReferenceSource=mesh.evidence(),
                    stateBasis=candidate['state_basis'])

    def scan(self):
        catalog=self.assets.catalog(self.world)
        base=json.loads((self.base/'scene-packages.json').read_text('utf-8'))
        # Reparse only original metadata to reconstruct local references. The
        # base game files/manifests are read only, never copied or regenerated.
        for item in base['packages']:
            asset='/Game/'+item['asset_path'].split('/Content/',1)[1].rsplit('.',1)[0]
            resolve=resolver_from_metadata(item)
            package=DecodedPackage(asset,item,resolve)
            self.registry.add(package)
            actors={e['outer'] for e in package.exports if e.get('outer',0)>0 and e['class'] in MESH_CLASSES}
            actors.update(i for i,e in enumerate(package.exports,1) if e['class'].startswith('/Game/'))
            for actor in sorted(actors):
                if package.exports[actor-1]['class'].startswith('/Game/'):
                    self.inspect_actor(package,actor)
        additional=[]
        for path in catalog:
            lower=path.casefold()
            if '/interactors' not in lower and '/la_mesh' not in lower and '/la_default' not in lower:continue
            if CONDITIONAL.search(path):
                self.audit.append(dict(package=path,decision='pending_review',reason='Conditional gameplay, quality or event layer not automatically unioned'));continue
            if re.search(r'_SQ_|_SSQ_|/LA_Meshs.*(?:Event|Broken|Destroyed)',path,re.I):
                self.audit.append(dict(package=path,decision='pending_review',reason='Alternative quality or event-state layer'));continue
            additional.append(path)
        print('BLUEPRINT_SCAN_PLAN',self.map_id,'base',len(base['packages']),'additional',len(additional),flush=True)
        for n,path in enumerate(additional,1):
            asset='/Game/'+path.split('/Content/',1)[1].rsplit('.',1)[0]
            try:
                package=self.registry.add(self.load_package(asset,'.umap'))
                self.scene_packages.append(package.package)
                actors={e['outer'] for e in package.exports if e.get('outer',0)>0 and (e['class'] in MESH_CLASSES or UNSUPPORTED_CLASSES.search(e['class']))}
                actors.update(i for i,e in enumerate(package.exports,1) if e['class'].startswith('/Game/'))
                for actor in sorted(actors):
                    if 'Component' not in package.exports[actor-1]['class']:self.inspect_actor(package,actor)
            except Exception as error:
                self.audit.append(dict(package=path,decision='pending_review',reason='Source package/default decode failed',error=str(error)))
            if n%20==0:
                self.assets.checkpoint();print('BLUEPRINT_SCAN',self.map_id,n,'/',len(additional),'accepted',len(self.accepted),flush=True)
        self.assets.checkpoint()
        save(self.output/'scene-packages.json',dict(source_platform='PC',map=self.name,packages=self.scene_packages))
        save(self.output/'blueprint-packages.json',dict(packages=[p.package for p in self.registry.packages.values() if not p.package['asset_path'].endswith('.umap')]))
        regressions=self.known_reproduction_regressions(self.accepted)
        save(self.output/'known-reproduction-regressions.json',regressions)
        save(self.output/'resolved-components.json',self.accepted)
        self.save_audit()
        print('BLUEPRINT_SCAN_DONE',self.map_id,len(self.accepted),dict(collections.Counter(a['decision'] for a in self.audit)),flush=True)

    def save_audit(self):
        save(self.output/'scene-component-audit.json',dict(mapId=self.map_id,source_platform='PC',
             source_client_version='1.101.37119.18.19',original_manifests_modified=False,
             decisions=dict(collections.Counter(a['decision'] for a in self.audit)),records=self.audit,
             property_decode_failures=self.package_failures,accepted_components=len(self.accepted),
             limitations=['Runtime construction functions, non-static components and conditional states are not fabricated.',
                         'Primary DesHLOD-tagged breakable static roots are resolved through their original Blueprint CDO, not replaced by generic HLOD meshes.',
                         'PC initial geometry is not an Android geometry or runtime-collision guarantee.']))

    def known_reproduction_regressions(self,instances):
        if self.map_id!='ascent':return []
        asset='/Game/Battlefield/Destructible/Structures/SM_IceLand_Building_WareHouse_Destruction/GeneBatch/SM_GeneBatch_H0_FF9FE36755AE135C67CE4BB3EC5749EA'
        expected={
            'BP_D_IceLand_Building_WareHouse_Destruction3_2': [1970.82546875,1724.573125,-217.34458984375],
            'BP_D_IceLand_Building_WareHouse_Destruction4': [1949.62359375,1744.4846875,-217.3363671875],
        }
        checks=[]
        for actor,xyz in expected.items():
            matches=[i for i in instances if i['actor']==actor and i['asset']==asset]
            if len(matches)!=1:raise ResolutionError('Known B1 missing-shell reproduction was not recovered exactly once: '+actor)
            item=matches[0];matrix=np.asarray(item['matrix_blender'])
            if not np.allclose(matrix[:3,3],xyz,rtol=0,atol=1e-8):raise ResolutionError('Known B1 source placement changed: '+actor)
            if 'BP_D_IceLand_Building_WareHouse_Destruction_01' not in item['mesh_reference_source']['package']:
                raise ResolutionError('Known B1 shell is not inherited from its exact Blueprint archetype')
            checks.append(dict(actor=actor,instanceId=item['id'],asset=asset,expectedBlenderOriginMeters=xyz,
                               actualBlenderOriginMeters=matrix[:3,3].tolist(),passed=True))
        return checks

    def geometry(self):
        if not self.accepted:self.accepted=json.loads((self.output/'resolved-components.json').read_text('utf-8'))
        # Geometry-only reruns must not trust stale decisions from an earlier
        # classifier revision. Preserve the source records, but downgrade any
        # newly identified decal/broken actor before publishing height inputs.
        if not self.audit and (self.output/'scene-component-audit.json').exists():
            previous=json.loads((self.output/'scene-component-audit.json').read_text('utf-8'))
            self.audit=previous['records'];self.package_failures=previous.get('property_decode_failures',[])
        retained=[]
        for item in self.accepted:
            damaged=re.search(r'Broken|_Destroyed|_Damage(?:d|State)?',item['actor']+' '+item['mesh_reference_source']['package'],re.I)
            decorative=DECORATIVE.search(item['asset'])
            uncertain_edge=re.search(r'_edge(?:_|\.|$)',item['asset'],re.I)
            nonstructural=not STRUCTURE.search(item['asset']+' '+item['actor'])
            if damaged or decorative or uncertain_edge or nonstructural:
                decision='pending_review' if damaged or uncertain_edge else 'excluded'
                reason=('Source actor/default explicitly names a broken/damaged state' if damaged else
                        'Separate edge-state mesh requires explicit initial visibility/state linkage' if uncertain_edge else
                        'Non-building prop is outside this structural supplement scope' if nonstructural else
                        'Decorative/decal reference is not a physical structure surface')
                for record in self.audit:
                    if record.get('decision')=='accepted' and record.get('name')==item['actor'] and record.get('component')==item['component_name'] and record.get('asset')==item['asset']:
                        record.update(decision=decision,reason=reason)
                continue
            retained.append(item)
        self.accepted=retained
        self.known_reproduction_regressions(self.accepted)
        save(self.output/'resolved-components.json',self.accepted)
        self.save_audit()
        references=sorted({i['asset'] for i in self.accepted})
        entries=self.assets.package_files(references)
        self.assets.extract_entries(entries,'verified supplemental initial structure render buffers')
        self.source.mkdir(parents=True,exist_ok=True);(self.source/'meshes').mkdir(exist_ok=True)
        meshes=[];failures=[]
        for ref in references:
            try:
                path=ext.source_path(ref)
                header=self.assets.manifest[(path+'.uasset').casefold()]
                h=self.output/header['file']
                p,_,_=read_package(h.read_bytes())
                classes=[e['class'] for e in p['exports'] if e['class'] in ('/Script/Engine.StaticMesh','/Script/Engine.DestructibleStaticMesh')]
                if len(classes)!=1:raise ResolutionError('Expected one original StaticMesh/DestructibleStaticMesh export')
                candidates=[];raw={}
                for suffix in ('.uexp','.ubulk','.uptnl'):
                    info=self.assets.manifest.get((path+suffix).casefold())
                    if not info:continue
                    data=(self.output/info['file']).read_bytes()
                    if hashlib.sha256(data).hexdigest()!=info['sha256']:raise ResolutionError('Recovered render bytes changed')
                    raw[info['file']]=data
                    for match in SIGNATURE.finditer(data):
                        try:candidates.append(dict(read_buffer(data,match.start(),allow_extended_layout=True),file=info['file'],path=info['path'],sha256=info['sha256']))
                        except (ValueError,struct.error):pass
                if not candidates:raise ResolutionError('No validated original static render buffer')
                best=max(candidates,key=lambda b:(b['vertex_count'],b['triangle_count']));data=raw[best['file']]
                vertices=np.frombuffer(data,'<f4',best['vertex_count']*3,best['vertex_offset']).reshape(-1,3).copy()
                vertices*=np.asarray([.01,-.01,.01],np.float32)
                faces=np.frombuffer(data,'<u4' if best['index_stride']==4 else '<u2',best['triangle_count']*3,best['index_offset']).reshape(-1,3).astype(np.int32)
                uvs,normals=extra_vertex_data(data,best)
                agreement=None
                if len(normals):
                    cross=np.cross(vertices[faces[:,1]]-vertices[faces[:,0]],vertices[faces[:,2]]-vertices[faces[:,0]])
                    valid=np.linalg.norm(cross,axis=1)>1e-8
                    agreement=float(np.mean(np.einsum('ij,ij->i',cross[valid],normals[faces].mean(axis=1)[valid])>0))
                    if agreement<.90:raise ResolutionError('Static source winding disagrees with independent tangent normals')
                identity=hashlib.sha256(ref.casefold().encode()).hexdigest()[:20]
                target=self.source/'meshes'/(identity+'.npz')
                attributes=dict(vertices=vertices,faces=faces,uvs=uvs,normals=normals)
                if target.exists():
                    with np.load(target,allow_pickle=False) as previous:
                        if not all(np.array_equal(previous[k],v) for k,v in attributes.items()):raise ResolutionError('Refusing to overwrite changed original geometry')
                else:np.savez_compressed(target,**attributes)
                meshes.append(dict(id=identity,asset=ref,geometry=target.relative_to(self.source).as_posix(),
                     bounds_min_m=vertices.min(axis=0).astype(float).tolist(),bounds_max_m=vertices.max(axis=0).astype(float).tolist(),
                     header=header['file'],buffer=best,all_validated_lods=candidates,normals_decoded=bool(len(normals)),
                     winding_normal_agreement=agreement,source_class=classes[0],name_from_verified_pak_index=True,
                     lod_selection='Largest validated original PC render LOD; preserved for independent surface-height sampling'))
            except Exception as error:failures.append(dict(asset=ref,error=str(error)))
        by_asset={m['asset']:m for m in meshes};instances=[]
        for original in self.accepted:
            if original['asset'] not in by_asset:continue
            item=copy.deepcopy(original);mesh=by_asset[item['asset']]
            lo,hi=np.asarray(mesh['bounds_min_m']),np.asarray(mesh['bounds_max_m'])
            corners=np.array([[x,y,z] for x in (lo[0],hi[0]) for y in (lo[1],hi[1]) for z in (lo[2],hi[2])])
            matrix=np.asarray(item['matrix_blender']);world=corners@matrix[:3,:3].T+matrix[:3,3]
            item['world_bounds']=[world.min(axis=0).tolist(),world.max(axis=0).tolist()]
            instances.append(item)
        mesh_report=dict(mapId=self.map_id,source_platform='PC',meshes=meshes,failures=failures,requested_meshes=len(references),decoded_meshes=len(meshes),
                         vertices=sum(m['buffer']['vertex_count'] for m in meshes),triangles=sum(m['buffer']['triangle_count'] for m in meshes))
        regressions=self.known_reproduction_regressions(instances)
        save(self.output/'known-reproduction-regressions.json',regressions)
        assembly=dict(mapId=self.map_id,source_platform='PC',source_client_version='1.101.37119.18.19',instances=instances,failures=failures,
             unique_meshes=len(meshes),complete_game_level=False,structure_instances_recovered=len(instances),
             known_reproduction_regressions=regressions,
             placement_source='Exact effective Blueprint/CDO parent hierarchy plus serialized placed overrides and native instance matrices',
             scope='Reviewed visible original primary structural static meshes only; no broken, edge, collision or event union')
        for suffix in ('','-highest-source'):
            save(self.source/('mesh-manifest'+suffix+'.json'),mesh_report)
            save(self.source/('assembly-manifest'+suffix+'.json'),assembly)
        self.assets.checkpoint()
        save(self.output/'supplement-summary.json',dict(mapId=self.map_id,meshes=len(meshes),instances=len(instances),failures=failures,
             sourceDirectory=str(self.source),highestOriginalLOD=True,originalManifestsModified=False,
             newRawBytes=self.assets.new_bytes,sourceManifestSHA256=dict(meshes=sha(self.source/'mesh-manifest.json'),assembly=sha(self.source/'assembly-manifest.json'))))
        print('BLUEPRINT_GEOMETRY_DONE',self.map_id,'meshes',len(meshes),'instances',len(instances),'failures',len(failures),flush=True)

    def base_scene_evidence(self):
        """Restore only accepted original base-scene pairs for independent QA.

        This changes no source mesh/assembly manifest or NPZ. Both the old base
        extraction SHA and the current verified Pak content must agree.
        """
        frozen=[self.source/name for name in ('mesh-manifest.json','assembly-manifest.json',
                  'mesh-manifest-highest-source.json','assembly-manifest-highest-source.json')]
        before={p.name:sha(p) for p in frozen}
        accepted=json.loads((self.source/'assembly-manifest.json').read_text('utf-8'))['instances']
        base_metadata=json.loads((self.base/'scene-packages.json').read_text('utf-8'))
        original=json.loads((self.base/'extraction-manifest.json').read_text('utf-8'))
        wanted_paths={i['package'] for i in accepted}
        packages=[p for p in base_metadata['packages'] if p['asset_path'] in wanted_paths]
        requested=[p['asset_path'].rsplit('.',1)[0]+suffix for p in packages for suffix in ('.umap','.uexp')]
        if requested:self.assets.lookup(wanted=requested)
        records=[];result=[]
        for package in sorted(packages,key=lambda p:p['asset_path']):
            copies={}
            for suffix in ('.umap','.uexp'):
                path=package['asset_path'].rsplit('.',1)[0]+suffix
                prior=original[path.casefold()]
                current=self.assets.extract(self.assets.entry(path))
                actual=sha(current)
                if actual!=prior['sha256']:raise ResolutionError('Current source differs from retained original base SHA: '+path)
                copies[suffix]=current.relative_to(self.output).as_posix()
                records.append(dict(path=path,file=copies[suffix],bytes=current.stat().st_size,
                                    sha256=actual,retainedOriginalSha256=prior['sha256'],matchesRetainedOriginal=True))
            item=copy.deepcopy(package)
            item.update(header_file=copies['.umap'],export_file=copies['.uexp'],verified_export_pair=True)
            result.append(item)
        self.assets.checkpoint()
        after={p.name:sha(p) for p in frozen}
        if after!=before:raise ResolutionError('Sparse evidence recovery changed frozen source manifests')
        evidence=dict(mapId=self.map_id,source_platform='PC',packages=result,
                      accepted_base_instance_ids=[i['id'] for i in accepted if i['package'] in {p['asset_path'] for p in packages}],
                      recoveredPackagePairs=len(result),recoveredFiles=records,
                      rawBytes=sum(r['bytes'] for r in records),frozenManifestSha256=before,
                      frozenManifestsUnchanged=True,
                      metadataSource=str(self.base/'scene-packages.json'),metadataSourceSha256=sha(self.base/'scene-packages.json'),
                      scope='Only original base scene packages containing accepted supplemental instances; no full-map recovery')
        save(self.output/'accepted-base-scene-packages.json',evidence)
        print('ACCEPTED_BASE_EVIDENCE_DONE',self.map_id,'packages',len(result),'instances',len(evidence['accepted_base_instance_ids']),
              'rawBytes',evidence['rawBytes'],'frozenUnchanged',True,flush=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map',choices=[*MAPS,'all'],required=True)
    parser.add_argument('--stage',choices=['scan','geometry','evidence','all'],default='all')
    parser.add_argument('--max-new-raw-mb',type=int,default=768)
    args=parser.parse_args()
    if not 32<=args.max_new_raw_mb<=2048:raise ValueError('Choose a bounded raw budget between 32 and 2048 MiB')
    for map_id in (MAPS if args.map=='all' else [args.map]):
        recovery=StructureRecovery(map_id,args.max_new_raw_mb)
        try:
            if args.stage in ('scan','all'):recovery.scan()
            if args.stage in ('geometry','all'):recovery.geometry()
            if args.stage in ('evidence','all'):recovery.base_scene_evidence()
        finally:recovery.assets.checkpoint()


if __name__=='__main__':main()
