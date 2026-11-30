"""Restore Skyline material bindings with bounded, lazy low-mip texture reads.

High-resolution external payloads are read only if the selected mip needs them,
then discarded. Source hashes and byte-span evidence remain in the reports.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import struct
import re

import numpy as np
from PIL import Image

from pc_skyline_common import ROOT, SOURCE, WORK, PREFIX, PROFILE, configure

extract, prepare, materials, texture = configure()


class Span:
    def __init__(self, owner, suffix, offset, size, flags):
        self.owner, self.suffix, self.offset, self.size, self.flags = owner, suffix, offset, size, flags

    def __len__(self):
        return self.size

    def __getitem__(self, key):
        return self.owner.external(self.suffix, self.offset, self.size)[key]

    def bytes(self):
        return self.owner.external(self.suffix, self.offset, self.size)


class LightReader(texture.Reader):
    def __init__(self, asset, assets):
        self.assets = assets
        self.temporary = []
        # A DTA may address a specifically named Texture2D export inside a
        # package containing several exports. Never guess by package basename
        # or select the first export: preserve the original object suffix.
        requested_export=asset.split('.',1)[1] if '.' in asset else None
        super().__init__(asset, assets.manifest)
        package,_,_=materials.read_package(prepare.checked_bytes(ROOT,self.header))
        name=requested_export or self.asset.rsplit('/',1)[-1]
        textures=[e for e in package['exports'] if 'Texture' in e['class']]
        target=[e for e in textures if e['name']==name]
        if not target and requested_export is None and len(textures)==1:target=textures
        if len(target)!=1:raise ValueError('Expected one named texture export: '+name)
        self.selected_export_name=target[0]['name']
        export=target[0];self.platform_start=export['serial_offset']-self.header['bytes']
        self.platform_end=self.platform_start+export['serial_size']

    def platform(self):
        # Some packages contain two independent Texture2D exports. Search only
        # the exact named export, retaining package-wide offsets for bulk data.
        matches=[]
        for match in re.finditer(rb'PF_[A-Za-z0-9_]+\x00',self.data[self.platform_start:self.platform_end]):
            at=self.platform_start+match.start()
            if at<16:continue
            w,h,z,n=struct.unpack_from('<4I',self.data,at-16)
            if 1<=w<=16384 and 1<=h<=16384 and 1<=(z&0x1fffffff)<=64 and n==len(match.group()):
                matches.append((at,match.group(),w,h,z))
        if len(matches)!=1:raise ValueError('Expected one validated named-export texture platform header')
        at,raw,w,h,z=matches[0];self.pos=at+len(raw)
        if z&0x40000000:self.read('II')
        first,count=self.read('ii')
        if not 0<=first<16 or not 0<=count<=16:raise ValueError('Invalid named source mip count')
        return raw[:-1].decode('ascii'),w,h,z&0x1fffffff,first,count

    def external(self, suffix, offset, size):
        identity = (self.virtual_path + suffix).casefold()
        if suffix not in self.externals:
            info = self.manifest.get(identity)
            if info is None or not (ROOT / info['file']).is_file():
                if info is not None:
                    self.assets.manifest.pop(identity)
                entry = self.assets.entries.get(identity)
                if entry is None:
                    raise ValueError('Selected source mip payload is unavailable: ' + self.asset + suffix)
                self.assets.extract(entry)
                self.temporary.append(identity)
                info = self.manifest[identity]
            self.externals[suffix] = prepare.checked_bytes(ROOT, info)
        raw = self.externals[suffix]
        start = offset + (0 if self._span_flags[suffix, offset, size] & 0x10000 else self.bulk_start)
        if not 0 <= start <= len(raw) - size:
            raise ValueError('External selected-mip span exceeds original payload')
        return raw[start:start+size]

    def bulk(self):
        at = self.pos
        flags = self.read('I')
        count, size = self.read('qq' if flags & 0x2000 else 'ii')
        offset = self.read('q')
        if flags & 0x8000:
            self.read('H')
        if flags & 0x4000:
            self.read('I'); self.read('q' if flags & 0x2000 else 'I'); self.read('q')
        if count != size or not 0 <= size <= 512*1024**2 or flags & 0x12:
            raise ValueError('Unsupported source bulk envelope')
        if flags & 0x40:
            start = self.pos
            self.pos += size
            if self.pos > len(self.data):
                raise ValueError('Inline texture span exceeds original payload')
            payload = self.data[start:self.pos]
            source = self.info['file']
        else:
            suffix = '.uptnl' if flags & 0x800 else '.ubulk'
            if not hasattr(self, '_span_flags'):
                self._span_flags = {}
            self._span_flags[suffix, offset, size] = flags
            payload = Span(self, suffix, offset, size, flags)
            start, source = offset, self.virtual_path + suffix
        self.bulk_checks.append(dict(header_offset=at, source=source, offset=start,
                                     bytes=size, flags=flags, lazy_external=isinstance(payload, Span)))
        return payload

    def decode(self, maximum=256):
        fmt, w, h, z, first, count = self.platform()
        mips = []
        for _ in range(count):
            if self.read('i') != 1:
                raise ValueError('Non-cooked source texture mip')
            payload = self.bulk()
            x, y, layers = self.read('iii')
            if not 1 <= x <= w or not 1 <= y <= h or layers not in (1, z):
                raise ValueError('Source mip dimensions disagree')
            if len(payload) != texture.expected_size(fmt, x, y, z):
                raise ValueError('Source mip byte length disagrees')
            mips.append(dict(width=x, height=y, slices=z, payload=payload))
        virtual = self.read('i')
        self.ordinary_mips = mips
        if virtual == 1:
            pixels, meta = self.virtual(maximum)
        elif virtual == 0 and mips:
            best = next((m for m in mips if max(m['width'], m['height']) <= maximum), mips[-1])
            payload = best['payload']
            pixels = texture.pixels(payload.bytes() if isinstance(payload, Span) else payload,
                                    fmt, best['width'], best['height'], z)
            meta = dict(layout='ordinary_source_mip', source_mips=count,
                        chosen_dimensions=[best['width'], best['height']], all_tiles_present=True)
        else:
            raise ValueError('No valid source texture mip data')
        return pixels, dict(asset=self.asset, format=fmt, declared_dimensions=[w, h], slices=z,
                            selected_source_texture_export=self.selected_export_name,
                            first_mip=first, source_sha256=self.info['sha256'],
                            bulk_span_checks=self.bulk_checks, low_mips_only=True, **meta)

    def discard(self):
        for identity in self.temporary:
            info = self.manifest[identity]
            path = (ROOT / info['file']).resolve()
            if ROOT.resolve() not in path.parents or 'raw' not in path.relative_to(ROOT.resolve()).parts:
                raise ValueError('Temporary payload escaped Skyline raw directory')
            path.unlink(missing_ok=True)
            info['temporary_payload_removed_after_low_mip_decode'] = True
        self.externals.clear()


def collect():
    original = extract.Assets.extract_entries
    def metadata_only(self, entries, label):
        if label == 'named material texture payloads':
            entries = [e for e in entries if e['path'].endswith(('.uasset', '.uexp'))]
            label = 'Skyline texture metadata only (external mips deferred)'
        return original(self, entries, label)
    extract.Assets.extract_entries = metadata_only
    try:
        materials.collect()
    finally:
        extract.Assets.extract_entries = original


def sections():
    materials.mesh_sections()
    path=WORK/'mesh-sections.json';report=json.loads(path.read_text('utf-8'))
    library={m['asset']:m for m in json.loads((SOURCE/'mesh-manifest.json').read_text('utf-8'))['meshes']}
    definitions=json.loads((WORK/'mesh-material-slots.json').read_text('utf-8'))['meshes']
    # Match every external LOD to its exact serialized bulk offset; identical
    # vertex/face counts alone cannot identify which material section it uses.
    for asset,mesh in library.items():
        old=report['meshes'].get(mesh['id'])
        if not old or mesh['buffer']['file'].endswith('.uexp'):continue
        data=(ROOT/mesh['header']).with_suffix('.uexp').read_bytes()
        tail=old['offset']+4+len(old['sections'])*old['stride']
        flags,count,size,offset=struct.unpack_from('<Iiiq',data,tail+12)
        bulk_start=(ROOT/mesh['header']).stat().st_size+len(data)-4
        if count!=size or count<=0 or offset+(0 if flags&0x10000 else bulk_start)+2!=mesh['buffer']['buffer_offset']:
            report['meshes'].pop(mesh['id']);report['failures'].append(dict(asset=asset,candidates=[]))
    remaining=[]
    for failure in report['failures']:
        mesh=library[failure['asset']];info=definitions[mesh['id']]
        data=(ROOT/mesh['header']).with_suffix('.uexp').read_bytes()
        geometry=np.load(SOURCE/mesh['geometry'],allow_pickle=False)
        indices=geometry['faces'].ravel();buffer=mesh['buffer'];found=[]
        for stride in (28,32,36,40):
            for count in range(1,min(64,len(info['material_slots']))+1):
                # Inline lower LOD metadata follows the previous LOD's entire
                # render buffer, often far beyond the old 6000-byte scan cap.
                if buffer['file'].endswith('.uexp'):
                    offsets=[buffer['buffer_offset']-14-4-count*stride]
                else:
                    token=struct.pack('<i',count);offsets=[];at=info['native_offset']
                    while (at:=data.find(token,at,info['export_end']))>=0:
                        offsets.append(at);at+=1
                for at in offsets:
                    if at<info['native_offset'] or at+4+count*stride+12>info['export_end']:continue
                    if struct.unpack_from('<i',data,at)[0]!=count:continue
                    first=0;rows=[]
                    for n in range(count):
                        raw=struct.unpack_from('<'+'i'*(stride//4),data,at+4+n*stride)
                        slot,offset,tri,lo,hi=raw[:5]
                        if (0<=slot<len(info['material_slots']) and tri==0 and offset==lo==hi==0
                                and all(v in (0,1) for v in raw[5:])):
                            rows.append(dict(slot=slot,first_triangle=0,triangles=0,min_vertex=0,max_vertex=0,
                                             explicitly_empty_source_lod_section=True))
                            continue
                        if not(0<=slot<len(info['material_slots']) and offset==first and tri>0 and offset+tri*3<=len(indices)
                               and 0<=lo<=hi<len(geometry['vertices']) and all(v in (0,1) for v in raw[5:])):break
                        values=indices[offset:offset+tri*3]
                        if values.min()!=lo or values.max()!=hi:break
                        rows.append(dict(slot=slot,first_triangle=offset//3,triangles=tri,min_vertex=lo,max_vertex=hi));first+=tri*3
                    if len(rows)!=count or first!=len(indices):continue
                    tail=at+4+count*stride;dev,cooked,inlined=struct.unpack_from('<fii',data,tail)
                    if not np.isfinite(dev) or dev<0 or cooked not in (0,1) or inlined not in (0,1):continue
                    if buffer['file'].endswith('.uexp'):
                        if not inlined or buffer['buffer_offset']!=tail+14:continue
                    else:
                        if inlined or tail+32>info['export_end']:continue
                        flags,bulk_count,bulk_size,bulk_offset=struct.unpack_from('<Iiiq',data,tail+12)
                        bulk_start=(ROOT/mesh['header']).stat().st_size+len(data)-4
                        if bulk_count!=bulk_size or bulk_count<=0 or bulk_offset+(0 if flags&0x10000 else bulk_start)+2!=buffer['buffer_offset']:continue
                    found.append(dict(offset=at,stride=stride,sections=rows,selected_source_lod_verified=True))
        unique={json.dumps(c['sections'],sort_keys=True):c for c in found}
        if len(unique)==1:report['meshes'][mesh['id']]=next(iter(unique.values()))
        else:remaining.append(dict(asset=mesh['asset'],candidates=found))
    report['failures']=remaining;extract.write_json(path,report)
    print('SKYLINE_SELECTED_LOD_SECTIONS',len(report['meshes']),'failures',len(remaining),flush=True)
    if remaining:raise ValueError(str(remaining[:3]))


def textures():
    import bake_pc_trench_materials as bake
    bake.OUT, bake.WORK = ROOT, WORK
    recipe_report = json.loads((WORK / 'material-recipes.json').read_text('utf-8'))
    recipes = recipe_report['materials']
    active = bake.active_materials()
    if 'None' in active and 'None' not in recipes:
        recipes['None']=dict(family='source_empty_slot',primary_texture=None,normal_texture=None,
                             textures={},scalars={},vectors={},switches={},chain=[],blend_mode='BLEND_Opaque',
                             shader_approximation=True,source_explicit_empty_material_slot=True)
        extract.write_json(WORK/'material-recipes.json',recipe_report)
    required = set()
    for path in active:
        recipe = recipes[path]
        required.update(p for p in (recipe.get('primary_texture'), recipe.get('normal_texture'),
                                    recipe.get('blend_mask'), *recipe.get('color_layers', [])) if p)
    assets = extract.Assets()
    entries = assets.package_files(required)
    available={e['path'].casefold() for e in entries}
    missing={p for p in required if any((extract.source_path(p)+suffix).casefold() not in available for suffix in ('.uasset','.uexp'))}
    if missing:
        # A few legacy materials remain in the installed PC scenes while their
        # texture payloads are absent from every installed Pak. Keep the real
        # geometry/binding and explicitly use a neutral preview, never borrow
        # an unrelated or name-similar image as if it were the original.
        for recipe in recipes.values():
            lost=[p for p in (recipe.get('primary_texture'),recipe.get('normal_texture'),
                              recipe.get('blend_mask'),*recipe.get('color_layers',[])) if p in missing]
            if not lost:continue
            recipe['unavailable_original_pc_textures']=lost
            if recipe.get('primary_texture') in missing or recipe.get('blend_mask') in missing or any(p in missing for p in recipe.get('color_layers',[])):
                recipe['original_primary_texture']=recipe.get('primary_texture')
                recipe['primary_texture']=None;recipe['family']='source_texture_missing_neutral_preview'
                recipe.pop('color_layers',None);recipe.pop('blend_mask',None)
            if recipe.get('normal_texture') in missing:
                recipe['original_normal_texture']=recipe.get('normal_texture');recipe['normal_texture']=None
        extract.write_json(WORK/'material-recipes.json',recipe_report)
        extract.write_json(WORK/'unavailable-textures.json',dict(source='Installed verified PC Pak indexes',
                           missing=sorted(missing),replacement='Explicit neutral preview; no synthetic source claim'))
        required-=missing
    assets.extract_entries([e for e in entries if e['path'].endswith(('.uasset', '.uexp'))],
                          'Active Skyline low-mip texture headers')
    output = WORK / 'textures'; output.mkdir(exist_ok=True)
    report_path = WORK / 'decoded-textures.json'
    old = json.loads(report_path.read_text('utf-8'))['textures'] if report_path.exists() else {}
    results, failures = {}, []
    for number, path in enumerate(sorted(required), 1):
        if path in old and all((WORK / f).is_file() for f in old[path]['png_files']):
            results[path] = old[path]; continue
        reader = None
        try:
            reader = LightReader(path, assets)
            images, info = reader.decode(PROFILE['albedo_max_pixels'])
            ident = hashlib.sha256(path.encode()).hexdigest()[:20]
            files = []
            for layer, pixels in enumerate(images):
                target = output / f'{ident}-{layer:02}.png'
                Image.fromarray(pixels).save(target, optimize=True)
                files.append(target.relative_to(WORK).as_posix())
            info.update(png_files=files, decoded_from_original_pc_payload=True)
            results[path] = info
        except (ValueError, KeyError, struct.error, OverflowError) as error:
            failures.append(dict(asset=path, error=str(error)))
        finally:
            if reader:
                reader.discard()
        if number % 100 == 0:
            extract.write_json(report_path, dict(textures=results, failures=failures))
            assets.checkpoint()
            print('SKYLINE_LOW_MIPS', number, '/', len(required), 'failed', len(failures), flush=True)
    assets.checkpoint()
    extract.write_json(report_path, dict(textures=results, failures=failures, profile=PROFILE))
    print('SKYLINE_LOW_MIPS_DONE', len(results), 'failed', len(failures), flush=True)
    if failures:
        print('TEXTURE_ERRORS', failures[:12], flush=True)
        raise ValueError('Resolve texture failures before portable material baking')
    bake.main(resolution_limit=PROFILE['albedo_max_pixels'])
    import prepare_pc_trench_light_preview as light
    light.OUT, light.WORK, light.DEST, light.PROFILE = ROOT, WORK, WORK / 'preview-light', PROFILE
    light.DEST.mkdir(exist_ok=True)
    light.materials()


def ground():
    import recover_pc_trench_ground as ground_reader
    ground_reader.OUT, ground_reader.WORK, ground_reader.MAP_PREFIX = ROOT, WORK, PREFIX
    ground_reader.collect()
    from list_plain_pak_assets import Cursor
    from read_plain_unreal_packages import read_package
    from bake_cracked_ground_basecolor import linear, srgb, sample_repeat
    report = json.loads((WORK / 'terrain-packages.json').read_text('utf-8'))
    packages = report['packages']
    clip = next(p for p in packages.values() if p['asset'].endswith('/WeightmapClipmap'))
    obj = next(e for e in clip['exports'] if e['outer'] == 0)
    _, fname, resolve = read_package((ROOT / clip['header_file']).read_bytes())
    data = (ROOT / clip['export_file']).read_bytes()
    tag = next(t for t in obj['properties'] if t['name'] == 'SubTexture')
    cur = Cursor(data, tag['data_offset'])
    if cur.number('i') != 0:
        raise ValueError('Unexpected removed source clipmap patches')
    patches = []
    for _ in range(cur.number('i')):
        x, y, mip = [cur.number('i') for _ in range(3)]
        path, sub = fname(cur).split('.')[0], cur.string()
        if sub:
            raise ValueError('Unexpected source clipmap subobject')
        if mip == 0:
            patches.append((x, y, path))
    assert cur.pos == tag['data_offset'] + tag['size']
    backups=[]
    backup_tag=next((t for t in obj['properties'] if t['name']=='BackupTextures'),None)
    if backup_tag:
        backup_cursor=Cursor(data,backup_tag['data_offset'])
        if backup_cursor.number('i')!=0:raise ValueError('Unexpected removed source backup weights')
        for _ in range(backup_cursor.number('i')):
            xyz=[backup_cursor.number('i') for _ in range(3)]
            backups.append((*xyz,resolve(backup_cursor.number('i')).split('.')[0]))
        assert backup_cursor.pos==backup_tag['data_offset']+backup_tag['size']
    xmin, ymin = min(p[0] for p in patches), min(p[1] for p in patches)
    nx, ny = 1+max(p[0] for p in patches)-xmin, 1+max(p[1] for p in patches)-ymin
    packed = np.zeros((ny*128, nx*128, 2), 'u1'); coverage = np.zeros((ny, nx), bool)
    dta = next(e for e in report['scene'] if 'DTAComponent' in e['class_name'])['values']
    array_ref = dta['DynamicTextureArrays'][0].split('.')[0]
    albedo = next(e for e in packages[array_ref]['exports'] if e['outer'] == 0)['values']['TextureArray']
    parameters = [p for p in dta['LayerParameters'] if p['TextureHeightScaleOffsetParameters'][-1] == 0]
    # Cooked texture arrays can leave an unused extra source layer parameter.
    # Its use is checked below against the actual packed weights, not guessed.
    if len(parameters)<len(albedo):raise ValueError('Insufficient source ground parameters')
    unused_parameters=parameters[len(albedo):];parameters=parameters[:len(albedo)]
    assets = extract.Assets()
    entries = assets.package_files([p[2] for p in patches] + albedo + [p[3] for p in backups])
    assets.extract_entries([e for e in entries if e['path'].endswith(('.uasset', '.uexp'))],
                          'Skyline source ground layer metadata')
    patch_sources = [];backup_pixels={};backup_fallbacks=[]
    def source_packed(path):
        reader=LightReader(path,assets)
        try:
            _,info=reader.decode(128);source=reader.ordinary_mips[0]
            if not(info['format']=='PF_G16' and source['width']==source['height']==128):
                raise ValueError('Unexpected source packed terrain weight texture')
            value=source['payload'];value=value.bytes() if isinstance(value,Span) else value
            return np.frombuffer(value,'u1').reshape(128,128,2).copy(),info
        finally:reader.discard()
    for x, y, path in patches:
        virtual=extract.source_path(path)
        if all((virtual+suffix).casefold() in assets.manifest for suffix in ('.uasset','.uexp')):
            pixels,info=source_packed(path);source_path=path;fallback=None
        else:
            candidates=[b for b in backups if b[0]*(128<<b[2])<=x*128 and (x+1)*128<=(b[0]+1)*(128<<b[2])
                        and b[1]*(128<<b[2])<=y*128 and (y+1)*128<=(b[1]+1)*(128<<b[2])]
            if not candidates:raise ValueError('Missing fine weight patch without a serialized source backup: '+path)
            bx,by,mip,source_path=min(candidates,key=lambda b:b[2])
            if source_path not in backup_pixels:backup_pixels[source_path]=source_packed(source_path)
            source,info=backup_pixels[source_path]
            xx=((x*128+np.arange(128))>>mip)-bx*128;yy=((y*128+np.arange(128))>>mip)-by*128
            assert xx.min()>=0 and yy.min()>=0 and xx.max()<128 and yy.max()<128
            pixels=source[yy[:,None],xx[None,:]]
            fallback=dict(x=x,y=y,missing_fine_path=path,serialized_backup=source_path,backup_mip=mip,
                          approximation='Source-declared coarse weight backup, nearest packed-ID sampling')
            backup_fallbacks.append(fallback)
        ix,iy=x-xmin,y-ymin;assert not coverage[iy,ix]
        packed[iy*128:(iy+1)*128,ix*128:(ix+1)*128]=pixels;coverage[iy,ix]=True
        patch_sources.append(dict(x=x,y=y,path=source_path,source_sha256=info['source_sha256'],source_backup=fallback))
    assert coverage.all()
    clip_actor=next(e['values'] for e in report['scene'] if e['class_name']=='/Script/Engine.ClipmapActor')
    origin=np.asarray(clip_actor['LeftTopWorldPosition'],np.float64)/100
    valid_width,valid_height=clip_actor['OriginTextureSize']
    packed=packed[:valid_height,:valid_width]
    output = WORK / 'preview-light/ground'; output.mkdir(parents=True, exist_ok=True)
    textures, layers = [], []
    for number, path in enumerate(albedo):
        reader = LightReader(path, assets)
        try:
            pixels, info = reader.decode(256)
            assert pixels.shape[0] == 1
            target = output / f'layer-{number:02}.png'
            Image.fromarray(pixels[0]).save(target, optimize=True)
            textures.append(linear(pixels[0,:,:,:3]))
            layers.append(dict(layer=number, path=path, png=target.name,
                               source_sha256=info['source_sha256']))
        finally:
            reader.discard()
    assets.checkpoint()
    terrain = np.load(SOURCE / 'terrain-heightfield.npz', allow_pickle=False)
    xs, ys = terrain['x_m'], terrain['y_ue_m']
    width, height = len(xs)-1, len(ys)-1
    assert width <= packed.shape[1]-2 and height <= packed.shape[0]-2
    ids = np.stack((packed[:,:,0] >> 3, packed[:,:,1] >> 3))
    factor_bits=packed[:,:,0]&7
    effective_layer_ids=sorted(set(map(int,np.unique(ids[0][factor_bits>0]))) |
                               set(map(int,np.unique(ids[1][factor_bits<7]))))
    maximum_layer=max(effective_layer_ids,default=0)
    if maximum_layer>=len(textures):
        # Some cooked DTAs retain a live weight layer absent from the named
        # high-resolution TextureArray list. Their serialized low-resolution
        # array is the game's own fallback; use its explicit slice rather
        # than fabricating a replacement colour or borrowing another layer.
        all_parameters=parameters+unused_parameters
        if maximum_layer>=len(all_parameters):raise ValueError('Ground weights exceed all source layer parameters')
        low_ref=dta['LowResTextureArrays'][0].split('.')[0]
        low_entries=assets.package_files([low_ref])
        assets.extract_entries([e for e in low_entries if e['path'].endswith(('.uasset','.uexp'))],
                              'Serialized source low-resolution ground array fallback')
        reader=LightReader(low_ref,assets)
        try:
            array,info=reader.decode(256)
            for layer in range(len(textures),maximum_layer+1):
                source_slice=all_parameters[layer]['TextureArrayIndexAndTillingStarEnd']>>16
                available_slice=0<=source_slice<len(array)
                pixels=array[source_slice] if available_slice else np.array([[[128,128,128,255]]],dtype='u1')
                target=output/f'layer-{layer:02}.png'
                Image.fromarray(pixels).save(target,optimize=True)
                textures.append(linear(pixels[:,:,:3]))
                visible=((ids[0]==layer)&(factor_bits>0))|((ids[1]==layer)&(factor_bits<7))
                layers.append(dict(layer=layer,path=low_ref,png=target.name,
                                   source_sha256=info['source_sha256'] if available_slice else None,
                                   queried_array_sha256=info['source_sha256'],source_array_slice=source_slice,
                                   source_low_resolution_array_fallback=available_slice,
                                   unbound_source_layer_neutral_preview=not available_slice,
                                   affected_weight_texels=int(visible.sum()),affected_weight_fraction=float(visible.mean()),
                                   note='Neutral preview only: source weight references an unbound colour slot' if not available_slice else 'Serialized source low-mip array slice'))
        finally:reader.discard()
        parameters=all_parameters[:len(textures)];unused_parameters=all_parameters[len(textures):]
    def evaluate(x,y):
        shape = np.broadcast_shapes(x.shape,y.shape)
        xx,yy = np.broadcast_arrays(x,y)
        px,py = np.clip(x-origin[0]-.5,0,packed.shape[1]-1),np.clip(y-origin[1]-.5,0,packed.shape[0]-1)
        ix,iy = np.floor(px).astype(int),np.floor(py).astype(int)
        tx,ty = px-ix,py-iy
        result=np.zeros((*shape,3),np.float32);total=np.zeros(shape,np.float32)
        for layer, image in enumerate(textures):
            weight=np.zeros(shape,np.float32)
            for ox,wx in ((0,1-tx),(1,tx)):
                for oy,wy in ((0,1-ty),(1,ty)):
                    value=packed[np.minimum(iy+oy,packed.shape[0]-1),np.minimum(ix+ox,packed.shape[1]-1)]
                    overlay,primary=value[...,0]>>3,value[...,1]>>3
                    factor=(value[...,0]&7).astype(np.float32)/7
                    weight+=((overlay==layer)*factor+(primary==layer)*(1-factor))*wx*wy
            mask=weight>1e-8
            if mask.any():
                scale=parameters[layer]['TillingParameter']
                result[mask]+=sample_repeat(image,xx[mask]*scale,(yy[mask]-float(ys[-1]))*scale)*weight[mask,None]
            total+=weight
        assert np.allclose(total,1,atol=1e-6)
        return srgb(result)
    tiles=[];tile=252;resolution=PROFILE['terrain_inner_pixels'];gutter=PROFILE['terrain_gutter_pixels']
    length=resolution+gutter*2
    for row in range(0,height,tile):
        for col in range(0,width,tile):
            tw,th=min(tile,width-col),min(tile,height-row)
            sx=(np.arange(length,dtype=np.float32)-gutter+.5)*tw/resolution
            sy=(np.arange(length,dtype=np.float32)-gutter+.5)*th/resolution
            image=np.empty((length,length,3),'u1')
            for at in range(0,length,64):
                image[at:at+64]=evaluate(float(xs[col])+sx[None,:],float(ys[row])+sy[at:at+64,None])
            target=output/f'ground-x{col:04}-y{row:04}.png';Image.fromarray(image).save(target,optimize=True)
            tiles.append(dict(x=col,y=row,metres_xy=[tw,th],resolution=resolution,gutter=gutter,png=target.name,
                              bytes=target.stat().st_size,sha256=hashlib.sha256(target.read_bytes()).hexdigest()))
        print('SKYLINE_GROUND',len(tiles),'/',((width+251)//252)*((height+251)//252),flush=True)
    np.savez_compressed(output/'source-packed-weightmap.npz',packed=packed)
    extract.write_json(output/'ground-bake-report.json',dict(source_platform='PC',tiles=tiles,layers=layers,
        parameters=parameters,weight_patches=patch_sources,weight_coverage_complete=True,profile=PROFILE,
        source_backup_fallbacks=backup_fallbacks,full_resolution_weight_patches_available=not bool(backup_fallbacks),
        unused_source_layer_parameters=unused_parameters,
        effective_layer_ids=effective_layer_ids,
        ignored_zero_weight_layer_ids=sorted(set(map(int,np.unique(ids)))-set(effective_layer_ids)),
        terrain_size_m=[width,height],local_origin_xy=[float(xs[0]),float(ys[0])],weight_origin_xy=origin.tolist(),source_texture_array=array_ref,
        complete_original_shader=False,approximation='Static low-mip layer colour and source UNORM3 weights; not full game shading'))
    print('SKYLINE_GROUND_DONE',len(layers),'layers',len(tiles),'tiles',flush=True)


if __name__ == '__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--stage',choices=('collect','sections','recipes','textures','ground'),required=True)
    args=p.parse_args()
    if args.stage=='collect':collect()
    elif args.stage=='sections':sections()
    elif args.stage=='recipes':materials.recipes()
    elif args.stage=='textures':textures()
    else:ground()
