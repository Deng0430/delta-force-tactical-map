"""Pure, provenance-preserving Unreal default-subobject inheritance resolution.

No file I/O or game-specific state guesses live here. A caller supplies decoded
packages; explicit instance properties (including ObjectProperty None) always win.
Native /Script defaults stop the chain rather than inventing assets or parents.
"""
from dataclasses import dataclass
import math

import numpy as np


class ResolutionError(ValueError):
    pass


def resolver_from_metadata(package):
    """Rebuild the native object resolver from retained, validated header tables.

    This is the same FPackageIndex outer/name operation as the byte reader; it
    avoids recovering gigabytes of previously cleaned scene bodies just to read
    imported class/template names. It does not infer any new object reference.
    """
    def resolve(index,seen=None):
        if not index:return 'None'
        seen=set() if seen is None else seen
        if index in seen:raise ResolutionError('Cyclic metadata object reference')
        seen.add(index)
        sequence,offset=(package['imports'],-index-1) if index<0 else (package['exports'],index-1)
        if not 0<=offset<len(sequence):raise ResolutionError('Invalid metadata object reference')
        entry=sequence[offset]
        parent=resolve(entry['outer'],seen)
        return (parent+'.' if parent!='None' else '')+entry['name']
    return resolve


@dataclass(frozen=True)
class PropertySource:
    package: object
    export_index: int
    tag: dict

    @property
    def value(self):
        return self.tag.get('value')

    def evidence(self):
        return dict(package=self.package.asset,export=self.export_index,
                    object=self.package.path(self.export_index),property=self.tag['name'])


class DecodedPackage:
    def __init__(self, asset, package, resolve, body=b''):
        self.asset=asset.split('.',1)[0]
        self.package=package
        self.exports=package['exports']
        self.resolve=resolve
        self.body=body
        self.by_path={self.path(i).casefold():i for i in range(1,len(self.exports)+1)}

    def canonical(self, reference):
        if not reference or reference=='None':return None
        if reference.startswith(('/Game/','/Script/')):return reference
        return self.asset+'.'+reference

    def path(self,index):
        return self.canonical(self.resolve(index))

    def own(self,index):
        return {t['name']:PropertySource(self,index,t) for t in self.exports[index-1].get('properties',[])}


class BlueprintRegistry:
    def __init__(self, loader):
        self.loader=loader
        self.packages={}
        self.cache={}
        self.failures=[]
        self.failed_packages={}

    def add(self, package):
        self.packages[package.asset.casefold()]=package
        return package

    def package(self, asset):
        asset=asset.split('.',1)[0]
        if not asset.startswith('/Game/'):return None
        key=asset.casefold()
        if key in self.failed_packages:raise ResolutionError(self.failed_packages[key])
        if key not in self.packages:
            try:self.add(self.loader(asset))
            except Exception as error:
                self.failed_packages[key]=str(error)
                raise
        return self.packages[key]

    def locate(self, reference):
        if not reference or not reference.startswith('/Game/'):return None
        package=self.package(reference)
        index=package.by_path.get(reference.casefold())
        if index is None:
            raise ResolutionError('Imported archetype is not present: '+reference)
        return package,index

    def parent_class(self, class_reference):
        if not class_reference or not class_reference.startswith('/Game/'):return None
        package=self.package(class_reference)
        name=class_reference.rsplit('.',1)[-1]
        matches=[(i,e) for i,e in enumerate(package.exports,1) if e['name']==name]
        if len(matches)!=1:raise ResolutionError('Generated class export is ambiguous: '+class_reference)
        index,export=matches[0]
        return package.canonical(package.resolve(export.get('super',0)))

    def class_cdo(self, class_reference):
        if not class_reference or not class_reference.startswith('/Game/'):return None
        package=self.package(class_reference)
        name='Default__'+class_reference.rsplit('.',1)[-1]
        matches=[i for i,e in enumerate(package.exports,1) if e['name']==name]
        if len(matches)!=1:raise ResolutionError('Generated class CDO is ambiguous: '+class_reference)
        return package,matches[0]

    def class_lineage(self,class_reference):
        result=[];seen=set()
        while class_reference and class_reference.startswith('/Game/'):
            if class_reference.casefold() in seen:raise ResolutionError('Cyclic blueprint superclass chain')
            seen.add(class_reference.casefold());result.append(class_reference)
            if len(result)>32:raise ResolutionError('Blueprint superclass chain exceeds bound')
            class_reference=self.parent_class(class_reference)
        if class_reference:result.append(class_reference)
        return result

    def effective(self,package,index,visited=()):
        identity=(package.asset.casefold(),index)
        if identity in visited:raise ResolutionError('Cyclic component/CDO template chain')
        if len(visited)>64:raise ResolutionError('Component/CDO template chain exceeds bound')
        if identity in self.cache:return self.cache[identity]
        failures=[f for f in package.package.get('property_failures',[]) if f.get('export')==index]
        if failures:raise ResolutionError('Property decoding failed on an inherited/placed provenance export: '+package.path(index))
        export=package.exports[index-1]
        result={};chain=[]
        template=package.canonical(package.resolve(export.get('template',0)))
        if template and template.startswith('/Game/'):
            base=self.locate(template)
            defaults,previous=self.effective(*base,visited+(identity,))
            result.update(defaults);chain.extend(previous)
        # Older cooked children sometimes point at a native template although
        # their generated parent class owns the inherited CDO subobject.
        elif export['name'].startswith('Default__'):
            cls=export['class']
            if not cls.startswith('/'):
                cls=package.asset+'.'+cls
            if cls.startswith('/Game/'):
                parent=self.parent_class(cls)
                if parent and parent.startswith('/Game/'):
                    defaults,previous=self.effective(*self.class_cdo(parent),visited+(identity,))
                    result.update(defaults);chain.extend(previous)
        elif export.get('outer',0)>0:
            owner=package.exports[export['outer']-1]
            if owner['name'].startswith('Default__'):
                cls=owner['class']
                if not cls.startswith('/'):cls=package.asset+'.'+cls
                if cls.startswith('/Game/'):
                    parent=self.parent_class(cls)
                    if parent and parent.startswith('/Game/'):
                        parent_package,parent_cdo=self.class_cdo(parent)
                        matches=[i for i,e in enumerate(parent_package.exports,1)
                                 if e.get('outer')==parent_cdo and e['name']==export['name']]
                        if len(matches)>1:raise ResolutionError('Ambiguous inherited default component')
                        if matches:
                            defaults,previous=self.effective(parent_package,matches[0],visited+(identity,))
                            result.update(defaults);chain.extend(previous)
        result.update(package.own(index))
        chain.append(dict(package=package.asset,export=index,object=package.path(index),
                          nativeTemplateStop=template if template and template.startswith('/Script/') else None))
        self.cache[identity]=(result,chain)
        return result,chain

    def actor_defaults(self,package,index):
        export=package.exports[index-1]
        defaults={};chain=[]
        cls=export['class']
        if cls.startswith('/Game/'):
            for ancestor in reversed(self.class_lineage(cls)):
                if ancestor.startswith('/Game/'):
                    values,proof=self.effective(*self.class_cdo(ancestor))
                    defaults.update(values);chain.extend(proof)
        own,proof=self.effective(package,index)
        defaults.update(own);chain.extend(proof)
        return defaults,chain

    def cdo_components(self,class_reference):
        components={}
        for ancestor in reversed(self.class_lineage(class_reference)):
            if not ancestor.startswith('/Game/'):continue
            package,cdo=self.class_cdo(ancestor)
            for i,export in enumerate(package.exports,1):
                if export.get('outer')==cdo and 'Component' in export['class']:
                    components[export['name']]=(package,i)
        return components


def property_object(source):
    if source is None:return None
    return source.package.canonical(source.value)


def ue_rotation(rotator):
    pitch,yaw,roll=map(math.radians,rotator)
    sp,cp=math.sin(pitch),math.cos(pitch)
    sy,cy=math.sin(yaw),math.cos(yaw)
    sr,cr=math.sin(roll),math.cos(roll)
    return np.array([[cp*cy,cy*sp*sr-cr*sy,-(cr*cy*sp+sr*sy)],
                     [cp*sy,sp*sr*sy+cr*cy,cy*sr-cr*sp*sy],
                     [sp,-cp*sr,cp*cr]],dtype=float)


class ActorComponents:
    """Resolve one placed actor's exact components, parent chain and transforms."""
    def __init__(self,registry,package,actor_index):
        self.registry,self.package,self.actor_index=registry,package,actor_index
        self.actor=package.exports[actor_index-1]
        self.actor_properties,self.actor_chain=registry.actor_defaults(package,actor_index)
        self.nodes={};self.actual_by_path={};self.matrix_cache={}
        for i,export in enumerate(package.exports,1):
            if export.get('outer')==actor_index and 'Component' in export['class']:
                self.add(export['name'],package,i,True)
        self.default_nodes={}
        if self.actor['class'].startswith('/Game/'):
            self.default_nodes=registry.cdo_components(self.actor['class'])
        # Referenced CDO default subobjects are instantiated by the native actor
        # constructor. SCS/function-created components are not synthesized here.
        for source in self.actor_properties.values():
            if source.tag.get('type')!='ObjectProperty':continue
            ref=property_object(source)
            if not ref or not ref.startswith('/Game/'):continue
            try:target=registry.locate(ref)
            except ResolutionError:continue
            if target is None:continue
            pkg,idx=target;export=pkg.exports[idx-1]
            if 'Component' not in export['class'] or export['name'] in self.nodes:continue
            if export['name'] in self.default_nodes:
                self.add(export['name'],pkg,idx,False)

    def add(self,name,package,index,actual):
        if name in self.nodes:raise ResolutionError('Ambiguous component name on placed actor: '+name)
        props,chain=self.registry.effective(package,index)
        node=dict(name=name,package=package,index=index,actual=actual,properties=props,chain=chain,
                  export=package.exports[index-1])
        self.nodes[name]=node
        if actual:self.actual_by_path[package.path(index).casefold()]=name
        return node

    def node_for_reference(self,source):
        ref=property_object(source)
        if not ref:return None
        if ref.casefold() in self.actual_by_path:return self.actual_by_path[ref.casefold()]
        target=self.registry.locate(ref)
        if not target:return None
        package,index=target;name=package.exports[index-1]['name']
        if name in self.nodes:return name
        if name in self.default_nodes:
            self.add(name,*self.default_nodes[name],False)
            return name
        raise ResolutionError('Inherited AttachParent is not a placed/default subobject: '+ref)

    def primary_names(self):
        names=set()
        for name in ('RootComponent','StaticMeshComponent','DestructibleStaticMeshComponent','BatchSMC','StaticMesh','Mesh'):
            source=self.actor_properties.get(name)
            if source is not None and source.tag.get('type')=='ObjectProperty':
                component=self.node_for_reference(source)
                if component:names.add(component)
        return names

    def matrix(self,name,visited=()):
        if name in self.matrix_cache:return self.matrix_cache[name]
        if name in visited or len(visited)>64:raise ResolutionError('Cyclic/too deep component attachment')
        node=self.nodes[name];props=node['properties']
        for key in ('bAbsoluteLocation','bAbsoluteRotation','bAbsoluteScale'):
            if props.get(key) is not None and props[key].value:
                raise ResolutionError('Absolute component transform requires separate handling: '+key)
        def value(key,default):return props[key].value if key in props else default
        location=np.asarray(value('RelativeLocation',[0,0,0]),dtype=float)
        rotation=value('RelativeRotation',[0,0,0]);scale=np.asarray(value('RelativeScale3D',[1,1,1]),dtype=float)
        local=np.eye(4);local[:3,:3]=ue_rotation(rotation)@np.diag(scale);local[:3,3]=location
        parents=[]
        if 'AttachParent' in props:
            parent=self.node_for_reference(props['AttachParent'])
            if parent:
                parent_matrix,parent_proof=self.matrix(parent,visited+(name,))
                local=parent_matrix@local;parents=parent_proof
        if not np.isfinite(local).all() or abs(np.linalg.det(local[:3,:3]))<1e-10:
            raise ResolutionError('Invalid component transform')
        # A synthetic root has no serialized placed-world transform. Do not
        # create an origin building when the actor location was not recovered.
        if not node['actual'] and not parents:
            raise ResolutionError('Default-only root lacks a placed world transform')
        proof=parents+[dict(component=name,object=node['package'].path(node['index']),
                           placedInstanceComponent=node['actual'],
                           effectiveTransformProperties={key:props[key].evidence() for key in
                                ('RelativeLocation','RelativeRotation','RelativeScale3D','AttachParent') if key in props},
                           templateChain=node['chain'])]
        self.matrix_cache[name]=(local,proof)
        return local,proof

    def effective_materials(self,name):
        source=self.nodes[name]['properties'].get('OverrideMaterials')
        if source is None:return []
        values=source.value
        if not isinstance(values,list):raise ResolutionError('Unparsed effective OverrideMaterials')
        return [value if isinstance(value,str) else None for value in values]
