"""Small native-package-shaped fixtures: no live assets or geometry synthesis."""
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parent))
import numpy as np
from pc_blueprint_inheritance import DecodedPackage,BlueprintRegistry,ActorComponents,ResolutionError,resolver_from_metadata


def tag(name,value,kind='ObjectProperty'):
    return dict(name=name,value=value,type=kind)


def package(asset,exports,refs):
    def resolve(index):
        if index==0:return 'None'
        return refs[index]
    return DecodedPackage(asset,dict(exports=exports),resolve)


def fixture(mesh_override='absent'):
    parent='/Game/Test/BP_Parent';child='/Game/Test/BP_Child';scene='/Game/Test/World'
    a=package(parent,[
        dict(name='BP_Parent_C',**{'class':'/Script/Engine.BlueprintGeneratedClass'},outer=0,template=0,super=-1,properties=[]),
        dict(name='Default__BP_Parent_C',**{'class':'BP_Parent_C'},outer=0,template=-2,properties=[tag('RootComponent','Default__BP_Parent_C.Root')]),
        dict(name='Root',**{'class':'/Script/Engine.StaticMeshComponent'},outer=2,template=-3,properties=[tag('StaticMesh','/Game/Buildings/Main.Main'),tag('RelativeScale3D',[2,2,2],'StructProperty')]),
    ],{1:'BP_Parent_C',2:'Default__BP_Parent_C',3:'Default__BP_Parent_C.Root',-1:'/Script/Engine.StaticMeshActor',-2:'/Script/Engine.Default__StaticMeshActor',-3:'/Script/Engine.Default__StaticMeshActor.StaticMeshComponent0'})
    b=package(child,[
        dict(name='BP_Child_C',**{'class':'/Script/Engine.BlueprintGeneratedClass'},outer=0,template=0,super=-1,properties=[]),
        dict(name='Default__BP_Child_C',**{'class':'BP_Child_C'},outer=0,template=-2,properties=[tag('RootComponent','Default__BP_Child_C.Root')]),
        dict(name='Root',**{'class':'/Script/Engine.StaticMeshComponent'},outer=2,template=-3,properties=[tag('RelativeRotation',[0,90,0],'StructProperty')]),
    ],{1:'BP_Child_C',2:'Default__BP_Child_C',3:'Default__BP_Child_C.Root',-1:parent+'.BP_Parent_C',-2:parent+'.Default__BP_Parent_C',-3:'/Script/Engine.Default__StaticMeshActor.StaticMeshComponent0'})
    properties=[tag('RelativeLocation',[1000,2000,3000],'StructProperty')]
    if mesh_override!='absent':properties.append(tag('StaticMesh',mesh_override))
    s=package(scene,[
        dict(name='Actor',**{'class':child+'.BP_Child_C'},outer=0,template=-1,properties=[tag('RootComponent','World.PersistentLevel.Actor.Root')]),
        dict(name='Root',**{'class':'/Script/Engine.StaticMeshComponent'},outer=1,template=-2,properties=properties),
    ],{1:'World.PersistentLevel.Actor',2:'World.PersistentLevel.Actor.Root',-1:child+'.Default__BP_Child_C',-2:child+'.Default__BP_Child_C.Root'})
    values={p.asset:p for p in (a,b,s)}
    registry=BlueprintRegistry(lambda ref:values[ref]);registry.add(s)
    return registry,s


class InheritanceTest(unittest.TestCase):
    def test_retained_header_metadata_rebuilds_exact_import_and_outer_paths(self):
        p=dict(imports=[dict(name='/Game/Test/BP',outer=0),dict(name='BP_C',outer=-1)],
               exports=[dict(name='World',outer=0),dict(name='Actor',outer=1),dict(name='Root',outer=2)])
        resolve=resolver_from_metadata(p)
        self.assertEqual(resolve(-2),'/Game/Test/BP.BP_C')
        self.assertEqual(resolve(3),'World.Actor.Root')
        self.assertEqual(resolve(0),'None')

    def test_retained_header_metadata_rejects_invalid_or_cyclic_links(self):
        resolve=resolver_from_metadata(dict(imports=[],exports=[dict(name='Root',outer=1)]))
        with self.assertRaisesRegex(ResolutionError,'Cyclic'):resolve(1)
        with self.assertRaisesRegex(ResolutionError,'Invalid'):resolve(-1)

    def test_parent_component_fallback_and_instance_transform(self):
        registry,scene=fixture();graph=ActorComponents(registry,scene,1)
        root=graph.nodes['Root'];props=root['properties']
        self.assertEqual(props['StaticMesh'].value,'/Game/Buildings/Main.Main')
        self.assertEqual(props['StaticMesh'].package.asset,'/Game/Test/BP_Parent')
        matrix,chain=graph.matrix('Root')
        np.testing.assert_allclose(matrix[:3,3],[1000,2000,3000])
        np.testing.assert_allclose(matrix[:3,:3],[[0,-2,0],[2,0,0],[0,0,2]],atol=1e-12)
        self.assertEqual(graph.primary_names(),{'Root'})
        self.assertEqual(len(root['chain']),3)

    def test_explicit_mesh_override_wins(self):
        registry,scene=fixture('/Game/Buildings/Alternative.Alternative')
        graph=ActorComponents(registry,scene,1)
        self.assertEqual(graph.nodes['Root']['properties']['StaticMesh'].value,'/Game/Buildings/Alternative.Alternative')

    def test_explicit_null_does_not_revive_default_mesh(self):
        registry,scene=fixture('None');graph=ActorComponents(registry,scene,1)
        self.assertEqual(graph.nodes['Root']['properties']['StaticMesh'].value,'None')

    def test_cycle_is_rejected(self):
        registry,scene=fixture()
        scene.exports[1]['properties'].append(tag('AttachParent','World.PersistentLevel.Actor.Root'))
        graph=ActorComponents(registry,scene,1)
        with self.assertRaisesRegex(ResolutionError,'Cyclic'):graph.matrix('Root')

    def test_inherited_visibility_and_material_override(self):
        registry,scene=fixture()
        child=registry.package('/Game/Test/BP_Child')
        child.exports[2]['properties'].extend([tag('bVisible',False,'BoolProperty'),tag('OverrideMaterials',['/Game/Mat/A.A','None'],'ArrayProperty')])
        graph=ActorComponents(registry,scene,1)
        self.assertFalse(graph.nodes['Root']['properties']['bVisible'].value)
        self.assertEqual(graph.effective_materials('Root'),['/Game/Mat/A.A','None'])

    def test_default_only_child_keeps_placed_root_and_parent_chain(self):
        registry,scene=fixture()
        child=registry.package('/Game/Test/BP_Child')
        child.exports[1]['properties'].append(tag('RoofComponent','Default__BP_Child_C.Roof'))
        child.exports.append(dict(name='Roof',**{'class':'/Script/Engine.StaticMeshComponent'},outer=2,template=0,
                                  properties=[tag('StaticMesh','/Game/Buildings/Roof.Roof'),
                                              tag('AttachParent','Default__BP_Child_C.Root'),
                                              tag('RelativeLocation',[10,0,0],'StructProperty')]))
        original_resolve=child.resolve
        child.resolve=lambda index:'Default__BP_Child_C.Roof' if index==4 else original_resolve(index)
        child.by_path={child.path(i).casefold():i for i in range(1,len(child.exports)+1)}
        graph=ActorComponents(registry,scene,1)
        self.assertFalse(graph.nodes['Roof']['actual'])
        matrix,chain=graph.matrix('Roof')
        np.testing.assert_allclose(matrix[:3,3],[1000,2020,3000],atol=1e-10)
        self.assertEqual(len(chain),2)

    def test_absolute_transform_is_not_silently_approximated(self):
        registry,scene=fixture()
        scene.exports[1]['properties'].append(tag('bAbsoluteLocation',True,'BoolProperty'))
        graph=ActorComponents(registry,scene,1)
        with self.assertRaisesRegex(ResolutionError,'Absolute'):graph.matrix('Root')

    def test_failed_provenance_export_cannot_fall_back_to_defaults(self):
        registry,scene=fixture()
        scene.package['property_failures']=[dict(export=2,field='property_tags')]
        with self.assertRaisesRegex(ResolutionError,'Property decoding failed'):
            ActorComponents(registry,scene,1)


if __name__=='__main__':unittest.main()
