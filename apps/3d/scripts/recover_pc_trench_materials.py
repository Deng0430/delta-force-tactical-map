"""Recover original named PC mesh materials and their texture dependencies.

No texture-name sorting or mobile material assignments are used. Shader effects
which cannot be translated are reported, not silently declared exact.
"""
import argparse
import collections
import hashlib
import json
import struct
import re

import numpy as np

from extract_pc_trench import Assets, OUT, source_path, write_json
from list_plain_pak_assets import Cursor
from pc_unreal_values import Values
from prepare_pc_trench import checked_bytes
from read_plain_unreal_packages import read_package, read_properties

WORK = OUT / 'material-data'
SOURCE = OUT / 'source-data'


class MaterialValues(Values):
    def atom(self, kind, cursor, end, subtype=None, depth=0):
        if kind == 'StructProperty' and subtype == 'LinearColor':
            return [cursor.number('f') for _ in range(4)]
        if kind == 'StructProperty' and subtype == 'Color':
            return [cursor.number('B') for _ in range(4)]
        return super().atom(kind, cursor, end, subtype, depth)

    def value(self, prop, depth=0):
        if prop['type']=='StructProperty' and prop.get('struct')=='Guid' and prop['size']==16:
            return self.data[prop['data_offset']:prop['data_offset']+16].hex()
        if prop['type']=='ArrayProperty' and prop['size']==4 and struct.unpack_from('<i',self.data,prop['data_offset'])[0]==0:
            return []
        return super().value(prop,depth)


def decode(path, manifest):
    virtual = source_path(path)
    header_info = manifest[(virtual+'.uasset').casefold()]
    body_info = manifest[(virtual+'.uexp').casefold()]
    a, b = checked_bytes(OUT, header_info), checked_bytes(OUT, body_info)
    package, fname, resolve = read_package(a)
    expected = max(e['serial_offset']+e['serial_size'] for e in package['exports'])-len(a)+4
    if len(b)!=expected or not b.endswith(b'\xc1\x83\x2a\x9e'):
        raise ValueError('Named package header/body bounds disagree: '+path)
    decoder = MaterialValues(b,fname,resolve)
    for i,e in enumerate(package['exports'],1):
        start = e['serial_offset']-len(a)
        props, stop = read_properties(b,start,start+e['serial_size'],fname,resolve)
        e.update(properties=props, values={p['name']:decoder.value(p) for p in props},native_offset=stop,object_path=resolve(i))
    package.update(asset=path.split('.')[0],header_file=header_info['file'],export_file=body_info['file'])
    return package


def mesh_sections():
    definitions=json.loads((WORK/'mesh-material-slots.json').read_text('utf-8'))
    meshes=json.loads((SOURCE/'mesh-manifest.json').read_text('utf-8'))['meshes']
    results,failures={},[]
    for mesh in meshes:
        info=definitions['meshes'][mesh['id']]
        data=(OUT/mesh['header']).with_suffix('.uexp').read_bytes()
        geometry=np.load(SOURCE/mesh['geometry'],allow_pickle=False)
        faces=geometry['faces'];indices=faces.ravel()
        candidates=[]
        start,end=info['native_offset'],info['export_end']
        for stride in (28,32,36,40):
            for at in range(start,min(end,start+6000)-4):
                count=struct.unpack_from('<i',data,at)[0]
                if not 1<=count<=min(64,len(info['material_slots'])) or at+4+count*stride+12>end:continue
                sections=[];first=0
                for number in range(count):
                    raw=struct.unpack_from('<'+'i'*(stride//4),data,at+4+number*stride)
                    material,offset,tri,lo,hi=raw[:5]
                    if not(0<=material<len(info['material_slots']) and offset==first and tri>0 and offset+tri*3<=len(indices)
                           and 0<=lo<=hi<len(geometry['vertices']) and all(v in (0,1) for v in raw[5:])):break
                    face_indices=indices[offset:offset+tri*3]
                    if face_indices.min()!=lo or face_indices.max()!=hi:break
                    sections.append(dict(slot=material,first_triangle=offset//3,triangles=tri,min_vertex=lo,max_vertex=hi))
                    first+=tri*3
                if len(sections)!=count or first!=len(indices):continue
                tail=at+4+count*stride
                deviation,cooked,inlined=struct.unpack_from('<fii',data,tail)
                if not np.isfinite(deviation) or deviation<0 or cooked not in (0,1) or inlined not in (0,1):continue
                buffer=mesh['buffer']
                if buffer['file'].endswith('.uexp'):
                    if not inlined or buffer['buffer_offset']!=tail+14:continue
                elif inlined:continue
                candidates.append(dict(offset=at,stride=stride,sections=sections))
        # Equivalent metadata repeated for identical LODs is harmless only when
        # it gives the same complete face->slot assignment.
        unique={json.dumps(c['sections'],sort_keys=True):c for c in candidates}
        if len(unique)!=1:
            failures.append(dict(asset=mesh['asset'],candidates=candidates))
        else:results[mesh['id']]=next(iter(unique.values()))
    write_json(WORK/'mesh-sections.json',dict(meshes=results,failures=failures))
    print('MESH_SECTIONS',len(results),'failures',len(failures),flush=True)
    if failures:print('SECTION_FAILURE_EXAMPLES',failures[:4],flush=True)


def recipes():
    packages=json.loads((WORK/'material-packages.json').read_text('utf-8'))['packages']
    cache={}
    def effective(path,seen=()):
        path=path.split('.')[0]
        if path in cache:return cache[path]
        if path in seen:raise ValueError('Cyclic source material parent')
        package=packages.get(path)
        result=dict(textures={},scalars={},vectors={},switches={},chain=[],blend_mode='BLEND_Opaque')
        if not package:return result
        root=next(e for e in package['exports'] if e['outer']==0 and ('Material' in e['class']))
        values=root['values'];parent=values.get('Parent','')
        if parent.startswith('/Game/'):
            old=effective(parent,seen+(path,))
            result={k:(dict(v) if isinstance(v,dict) else list(v) if isinstance(v,list) else v) for k,v in old.items()}
        for e in package['exports']:
            v=e['values'];name=v.get('ParameterName');kind=e['class']
            if not name:continue
            if 'TextureSampleParameter' in kind and v.get('Texture','').startswith('/Game/'):result['textures'].setdefault(name,v['Texture'].split('.')[0])
            elif 'ScalarParameter' in kind:result['scalars'].setdefault(name,v.get('DefaultValue',0.))
            elif 'VectorParameter' in kind and isinstance(v.get('DefaultValue'),list):result['vectors'].setdefault(name,v['DefaultValue'])
            elif 'StaticSwitchParameter' in kind:result['switches'].setdefault(name,v.get('DefaultValue',False))
        for field,key in [('TextureParameterValues','textures'),('ScalarParameterValues','scalars'),('VectorParameterValues','vectors')]:
            for item in values.get(field,[]):
                name=item.get('ParameterInfo',{}).get('Name');value=item.get('ParameterValue')
                if name and value is not None:result[key][name]=value.split('.')[0] if key=='textures' else value
        for item in values.get('StaticParameters',{}).get('StaticSwitchParameters',[]):
            if item.get('bOverride'):result['switches'][item['ParameterInfo']['Name']]=item['Value']
        overrides=values.get('BasePropertyOverrides',{})
        result['blend_mode']=overrides.get('BlendMode',values.get('BlendMode',result['blend_mode']))
        result['chain'].append(path)
        cache[path]=result
        return result
    requested=json.loads((WORK/'mesh-material-slots.json').read_text('utf-8'))['material_references']
    output={};required=set()
    for path in requested:
        result=effective(path)
        textures=result['textures']
        valid=lambda p:isinstance(p,str) and p.startswith('/Game/') and not any(x in p for x in ('BadTips','T_Default_Black','T_Default_White','White_4x4'))
        layers=[textures.get(f'{n:02}_{c}_Base') for n,c in ((1,'R'),(2,'G'),(3,'B'))]
        layers=[x for x in layers if valid(x)]
        mask=textures.get('BlendMask')
        if len(layers)>=2 and valid(mask):
            result.update(family='source_multilayer_static_preview',color_layers=layers,blend_mask=mask,
                          primary_texture=layers[0],shader_approximation=True)
            required.update(layers);required.add(mask)
        else:
            keys=['BaseColorMap','BaseColorMap_SVT','BaseLayer_BaseColor_Height','BaseColorTex_PC','BaseColor','DecalTexture','DecalTex']
            primary=next((textures[k] for k in keys if k in textures and valid(textures[k])),None)
            first_layer_preview=not primary and bool(layers)
            if first_layer_preview:primary=layers[0]
            result.update(family='source_layer_primary_static_preview' if first_layer_preview else 'source_basecolor' if primary else 'unresolved_or_constant',primary_texture=primary,
                          shader_approximation=any('Rock' in p or 'TwoLayer' in p or 'Road' in p for p in result['chain']))
            if first_layer_preview:
                result['shader_approximation']=True
                result['unrestored_layer_blending']='Source first-layer colour only; vertex/height-driven second layer not reproduced'
            if primary:required.add(primary)
        normal=next((textures[k] for k in ('NormalMap','NormalMap_SVT','NRMap','BaseLayer_NAR','NRMMap','01_R_Normal') if k in textures and valid(textures[k])),None)
        result['normal_texture']=normal
        if normal:required.add(normal)
        output[path]=result
    write_json(WORK/'material-recipes.json',dict(materials=output,required_textures=sorted(required),
                   shader_scope='Original binding and parameters; static base-colour approximation for layered/advanced shaders, not the complete game shader'))
    print('MATERIAL_RECIPES',collections.Counter(r['family'] for r in output.values()),'textures',len(required),flush=True)


def decode_textures():
    from pc_texture_io import Reader
    from PIL import Image
    required=json.loads((WORK/'material-recipes.json').read_text('utf-8'))['required_textures']
    manifest=json.loads((OUT/'extraction-manifest.json').read_text('utf-8'))
    folder=WORK/'textures';folder.mkdir(exist_ok=True)
    report_path=WORK/'decoded-textures.json'
    old=json.loads(report_path.read_text('utf-8'))['textures'] if report_path.exists() else {}
    results,failures={},[]
    for i,path in enumerate(required,1):
        if path in old and all((WORK/p).exists() for p in old[path]['png_files']):
            results[path]=old[path];continue
        try:
            images,info=Reader(path,manifest).decode(1024)
            files=[]
            ident=hashlib.sha256(path.encode()).hexdigest()[:20]
            for layer,image in enumerate(images):
                file=folder/(ident+f'-{layer:02}.png')
                Image.fromarray(image).save(file)
                files.append(file.relative_to(WORK).as_posix())
            info.update(png_files=files,decoded_from_original_pc_payload=True)
            results[path]=info
        except (ValueError,KeyError,struct.error,OverflowError) as error:
            failures.append(dict(asset=path,error=str(error)))
        if i%100==0:
            write_json(report_path,dict(textures=results,failures=failures))
            print('DECODE_PC_TEXTURES',i,'/',len(required),'failed',len(failures),flush=True)
    write_json(report_path,dict(textures=results,failures=failures))
    print('DECODE_PC_TEXTURES_DONE',len(results),'failed',len(failures),'types',collections.Counter(r['layout'] for r in results.values()),flush=True)
    if failures:print('TEXTURE_FAILURE_EXAMPLES',failures[:12],flush=True)


def collect():
    WORK.mkdir(exist_ok=True)
    manifest = json.loads((OUT/'extraction-manifest.json').read_text('utf-8'))
    meshes = json.loads((SOURCE/'mesh-manifest.json').read_text('utf-8'))['meshes']
    scene = json.loads((OUT/'scene-packages.json').read_text('utf-8'))['packages']
    definitions, refs, overrides = {},set(),[]
    for mesh in meshes:
        package = decode(mesh['asset'],manifest)
        e = next(e for e in package['exports'] if e['class']=='/Script/Engine.StaticMesh')
        slots = e['values'].get('StaticMaterials',[])
        if not isinstance(slots,list):
            raise ValueError('Unparsed StaticMaterials: '+mesh['asset'])
        paths = [s.get('MaterialInterface') for s in slots]
        refs.update(p.split('.')[0] for p in paths if p and p.startswith('/Game/'))
        definitions[mesh['id']] = dict(asset=mesh['asset'],material_slots=slots,
                                      native_offset=e['native_offset'],export_end=e['serial_offset']-package['header_size']+e['serial_size'])
    for package in scene:
        _,fname,resolve = read_package((OUT/package['header_file']).read_bytes())
        decoder = MaterialValues((OUT/package['export_file']).read_bytes(),fname,resolve)
        for i,e in enumerate(package['exports'],1):
            relevant = [p for p in e.get('properties',[]) if p['name']=='OverrideMaterials']
            if relevant:
                values = decoder.value(relevant[0])
                if not isinstance(values,list):
                    raise ValueError('Unparsed component material override')
                refs.update(p.split('.')[0] for p in values if p.startswith('/Game/'))
                overrides.append(dict(package=package['asset_path'],component=i,materials=values))
    # Blueprint defaults can provide material overrides even when the placed
    # instance serializes neither OverrideMaterials nor its inherited mesh.
    # The supplemental assembly keeps the effective, slot-indexed values.
    assembly_path=SOURCE/'assembly-manifest.json'
    if assembly_path.exists():
        effective_overrides={(o['package'],o['component']):o for o in overrides}
        for item in json.loads(assembly_path.read_text('utf-8'))['instances']:
            values=item.get('source_material_overrides')
            if values is None:continue
            if not isinstance(values,list):raise ValueError('Invalid inherited material override list')
            values=[p if isinstance(p,str) and p else 'None' for p in values]
            refs.update(p.split('.')[0] for p in values if p.startswith('/Game/'))
            if item['component'] is None:continue
            effective_overrides[item['package'],item['component']]=dict(
                package=item['package'],component=item['component'],materials=values,
                inherited_blueprint_defaults_and_instance_overrides=True)
        overrides=list(effective_overrides.values())
    write_json(WORK/'mesh-material-slots.json',dict(meshes=definitions,overrides=overrides,material_references=sorted(refs)))
    print('MATERIAL_SLOTS',len(definitions),'unique materials',len(refs),'component overrides',len(overrides),flush=True)
    assets = Assets()
    packages, missing, textures, seen = {},[],set(),set()
    frontier = refs
    for level in range(10):
        if not frontier:
            break
        seen.update(frontier)
        entries = assets.package_files(frontier)
        available = {e['path'].casefold() for e in entries}
        missing.extend(p for p in frontier if (source_path(p)+'.uasset').casefold() not in available)
        assets.extract_entries(entries,f'material dependencies depth {level}')
        next_refs = set()
        for ref in sorted(frontier):
            if (source_path(ref)+'.uasset').casefold() not in assets.manifest:
                continue
            package = decode(ref,assets.manifest)
            packages[ref] = package
            for obj in package['imports']:
                if not obj['path'].startswith('/Game/'):
                    continue
                if obj['class'] in ('Material','MaterialInstanceConstant','VirtualMaterialInstanceConstant'):
                    next_refs.add(obj['path'].split('.')[0])
                elif obj['class'] in ('Texture2D','Texture2DArray','TextureCube','VirtualTexture2D','TextureExternal'):
                    textures.add(obj['path'].split('.')[0])
        frontier = next_refs-seen
        write_json(WORK/'material-packages.json',dict(packages=packages,texture_references=sorted(textures),missing=missing))
        print('MATERIAL_DEPTH',level,'packages',len(packages),'textures',len(textures),'next',len(frontier),flush=True)
    if frontier:
        raise ValueError('Material parent graph exceeded bounded traversal depth')
    entries = assets.package_files(textures)
    assets.extract_entries(entries,'named material texture payloads')
    write_json(WORK/'material-packages.json',dict(packages=packages,texture_references=sorted(textures),missing=missing))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage',choices=('collect','sections','recipes','textures'),default='collect')
    args=parser.parse_args()
    if args.stage=='collect':collect()
    elif args.stage=='sections':mesh_sections()
    elif args.stage=='recipes':recipes()
    else:decode_textures()
