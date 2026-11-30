"""Restore static PC vehicle display assemblies from Blueprint SCS data.

Wheel transforms and part hierarchy are serialized source values. Track-link
preview placement follows source Hermite splines/size; runtime track phase and
deformation are not claimed as an exact animation reconstruction.
"""
import hashlib
import json
import math
import sys

import numpy as np
from scipy.spatial.transform import Rotation

sys.dont_write_bytecode=True
from extract_pc_vehicle_targets import ROOT
from extract_pc_trench import write_json

C=np.diag([.01,-.01,.01,1.]);CI=np.linalg.inv(C)


def local(values):
    pitch,yaw,roll=np.radians(values.get('RelativeRotation',[0,0,0]))
    # UE FRotator -> quaternion, independently consistent with the existing
    # source component reader. Scale remains in source-centimetre coordinates.
    sp,cp,sy,cy,sr,cr=math.sin(pitch/2),math.cos(pitch/2),math.sin(yaw/2),math.cos(yaw/2),math.sin(roll/2),math.cos(roll/2)
    quat=[cr*sp*sy-sr*cp*cy,-cr*sp*cy-sr*cp*sy,cr*cp*sy-sr*sp*cy,cr*cp*cy+sr*sp*sy]
    result=np.eye(4);result[:3,:3]=Rotation.from_quat(quat).as_matrix()@np.diag(values.get('RelativeScale3D',[1,1,1]))
    result[:3,3]=values.get('RelativeLocation',[0,0,0]);return result


def native_transform(values):
    result=np.eye(4);result[:3,:3]=Rotation.from_quat(values['Rotation']).as_matrix()@np.diag(values['Scale3D'])
    result[:3,3]=values['Translation'];return result


def prepare():
    source=ROOT/'source-data'
    static=json.loads((source/'mesh-manifest.json').read_text('utf-8'))['meshes']
    skeletal=json.loads((source/'skeletal-reference-manifest.json').read_text('utf-8'))['meshes']
    meshes={m['asset']:dict(m,mesh_kind='static') for m in static}
    meshes.update({m['asset']:dict(m,mesh_kind='skeletal-reference-pose') for m in skeletal})
    packages=json.loads((ROOT/'decoded-packages.json').read_text('utf-8'))['packages']
    results={}
    for key,suffix in [('mbt','/BP_Tank_HD.uasset'),('ifv','/BP_LAV25_HD.uasset')]:
        package=next(p for p in packages if p['asset'].endswith(suffix));exports=package['exports']
        objects={e['object_path']:e for e in exports};byname={e['name']:e for e in exports}
        nodes=[e for e in exports if e['class']=='/Script/Engine.SCS_Node'];parents={}
        for node in nodes:
            v=node['values'];template=v.get('ComponentTemplate')
            if not template:continue
            parent_name=v.get('ParentComponentOrVariableName')
            if parent_name and parent_name in byname:parents[template]=byname[parent_name]['object_path']
            for child in v.get('ChildNodes',[]):
                child_template=objects[child]['values'].get('ComponentTemplate')
                if child_template:parents[child_template]=template
        for e in exports:
            parent=e['values'].get('AttachParent')
            if isinstance(parent,str) and parent in objects:parents[e['object_path']]=parent
        cache={}
        def world(path,chain=()):
            if path in cache:return cache[path]
            if path in chain:raise ValueError('Cyclic source SCS parent')
            obj=objects[path];m=local(obj['values']);parent=parents.get(path)
            if parent:m=world(parent,(*chain,path))@m
            cache[path]=m;return m
        def role(path):
            chain=[]
            while path:
                chain.append(objects[path]['name'].lower());path=parents.get(path)
            text=' '.join(chain)
            return 'optional_module' if any(s in text for s in ('carrier_weapon','point_machinegun_02','point_machinegun_03','point_scanning','tank_m1_bar_gun')) else 'source_geometry'
        instances=[];missing=[]
        def add(obj,ref,matrix,ordinal=0,kind=None,provenance=None):
            mesh=meshes.get(ref)
            if mesh is None:missing.append({'component':obj['name'],'asset':ref});return
            ident=hashlib.sha256((obj['object_path']+str(ordinal)+str(kind)).encode()).hexdigest()[:20]
            instances.append({'id':ident,'component':obj['name'],'component_object_path':obj['object_path'],
                'mesh_id':mesh['id'],'asset':ref,'matrix_blender':(C@matrix@CI).tolist(),
                'source_matrix_ue':matrix.tolist(),'render_role':kind or role(obj['object_path']),
                'ordinal':ordinal,'provenance':provenance or 'Serialized source SCS hierarchy and component transform'})
        for obj in exports:
            v=obj['values'];ref=v.get('StaticMesh') or v.get('SkeletalMesh')
            if not isinstance(ref,str) or not ref.startswith('/Game/Models/Vehicles/'):continue
            ref=ref.split('.')[0]
            if v.get('bHiddenInGame') or v.get('bVisible') is False or v.get('bOnlyOwnerSee'):continue
            matrix=world(obj['object_path'])
            wheel=v.get('InitWheelTransforms')
            if isinstance(wheel,list):
                for ordinal,transform in enumerate(wheel):add(obj,ref,matrix@native_transform(transform),ordinal,provenance='Serialized InitWheelTransforms, not estimated wheel positions')
            else:
                # LAV25_Base_3P contains the eight visible suspension/hub
                # assemblies, not a duplicate hull or a collision substitute.
                add(obj,ref,matrix)
        if key=='mbt':
            track_ref='/Game/Models/Vehicles/TankM1/Appearance_Base/track_3P'
            for obj in exports:
                v=obj['values']
                if 'TrackSpline' not in obj['name'] or 'SplineCurves' not in v:continue
                curve=v['SplineCurves'];points=curve['Position']['Points'];table=curve['ReparamTable']['Points']
                if not isinstance(points,list) or not isinstance(table,list):raise ValueError('Track source curve unparsed')
                distances=np.array([p['InVal'] for p in table]);params=np.array([p['OutVal'] for p in table])
                step=v['TrackSize'];base=world(obj['object_path'])
                for ordinal,distance in enumerate(np.arange(0,distances[-1],step)):
                    parameter=float(np.interp(distance,distances,params));i=min(int(parameter),len(points)-2);u=parameter-i
                    p,q=points[i],points[i+1];a,b=np.asarray(p['OutVal']),np.asarray(q['OutVal'])
                    ta,tb=np.asarray(p['LeaveTangent']),np.asarray(q['ArriveTangent'])
                    position=(2*u**3-3*u**2+1)*a+(u**3-2*u**2+u)*ta+(-2*u**3+3*u**2)*b+(u**3-u**2)*tb
                    tangent=(6*u*u-6*u)*a+(3*u*u-4*u+1)*ta+(-6*u*u+6*u)*b+(3*u*u-2*u)*tb
                    x=tangent/np.linalg.norm(tangent);y=np.array([0.,1.,0.]);z=np.cross(x,y);z/=np.linalg.norm(z);y=np.cross(z,x)
                    m=np.eye(4);m[:3,:3]=np.c_[x,y,z];m[:3,3]=position
                    add(obj,track_ref,base@m,ordinal,provenance='Static link preview from source spline, source reparam table and TrackSize; animation phase not restored')
        results[key]={'blueprint':package['asset'],'instances':instances,'missing_meshes':missing,
                      'scs_parent_map':parents,'runtime_vehicle_logic_executed':False}
        print('VEHICLE_ASSEMBLY',key,len(instances),'parts;',len(missing),'missing',flush=True)
    write_json(source/'vehicle-assembly.json',{'vehicles':results,'meshes':meshes,'source_platform':'PC'})


if __name__=='__main__':prepare()
