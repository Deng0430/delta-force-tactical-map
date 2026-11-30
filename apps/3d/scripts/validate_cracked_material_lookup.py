"""Independent source-byte, pixel-crop and embedded GLB texture checks."""
import hashlib
import io
import json
from pathlib import Path
import struct

import numpy as np
from PIL import Image

BASE=Path(__file__).resolve().parents[1]
OUT=BASE/'resources'/'exports-cracked-source-materials'
RAW=BASE/'resources'/'backup-20261109111225'/'plain-chunk82'
WORK=BASE/'resources'/'cracked-material-work'


def main():
    lookup=json.loads((OUT/'source-material-lookup.json').read_text())
    built=json.loads((OUT/'source-material-build-report.json').read_text())
    rectangles=0
    expected_images={}
    atlas_cache={}
    for group in lookup['groups']:
        data=(RAW/group['source_parameter_record']).read_bytes()
        assert hashlib.sha256(data).hexdigest()==group['source_parameter_sha256']
        for slot in group['slots']:
            occupancy=np.zeros((32,32),dtype=np.uint8)
            for r in slot['rectangles']:
                value=struct.unpack_from('<f',data,r['packed_float_source_offset'])[0]
                assert value==r['packed_float']
                x,y,w,h=r['grid']
                # Independent re-encoding, not the decoder's bit extraction.
                assert int(value)==(x*32+y)*32+w-1 and w==h
                assert w>0 and w&(w-1)==0 and 0<=x<=32-w and 0<=y<=32-h
                assert x%w==0 and y%h==0
                occupancy[y:y+h,x:x+w]+=1
                rectangles+=1
            assert occupancy.max()==1
            assert int((occupancy>0).sum())==slot['covered_grid_cells']
        for texture in group['textures']:
            if texture['source_atlas'] not in atlas_cache:
                atlas_cache[texture['source_atlas']]=Image.open(WORK/'textures'/texture['source_atlas']).convert('RGBA')
            original=atlas_cache[texture['source_atlas']]
            crop=original.crop(tuple(texture['pixel_rectangle']))
            actual=Image.open(OUT/texture['path']).convert('RGBA')
            assert crop.size==actual.size and crop.tobytes()==actual.tobytes()
            if texture['slot']==0:
                pixels=np.asarray(actual.convert('RGB'))
                expected_images[f"SOURCE_BASECOLOR_{group['group']}_{texture['material_id']:03}"]=pixels
                expected_images[Path(texture['path']).stem]=pixels
    raw=(OUT/'cracked-source-body-materials.glb').read_bytes()
    assert struct.unpack_from('<4sII',raw)==(b'glTF',2,len(raw))
    length,kind=struct.unpack_from('<I4s',raw,12)
    assert kind==b'JSON'
    gltf=json.loads(raw[20:20+length])
    binary_length,binary_kind=struct.unpack_from('<I4s',raw,20+length)
    assert binary_kind==b'BIN\x00'
    binary=raw[28+length:28+length+binary_length]
    assert not gltf.get('cameras')
    images_checked=0
    max_pixel_difference=0
    for image in gltf['images']:
        assert 'uri' not in image and 'bufferView' in image
        view=gltf['bufferViews'][image['bufferView']]
        start=view.get('byteOffset',0)
        image_bytes=binary[start:start+view['byteLength']]
        actual=np.asarray(Image.open(io.BytesIO(image_bytes)).convert('RGB'))
        expected=expected_images[image['name']]
        assert actual.shape==expected.shape
        delta=int(np.max(np.abs(actual.astype(np.int16)-expected.astype(np.int16))))
        assert delta<=1,(image['name'],delta)
        max_pixel_difference=max(max_pixel_difference,delta)
        images_checked+=1
    assert images_checked==len(built['used_material_ids'])
    for material in gltf['materials']:
        if material['name'].startswith('SOURCE_GENEBATCH_'):
            assert 'baseColorTexture' in material['pbrMetallicRoughness']
            assert material.get('alphaMode','OPAQUE')=='OPAQUE'
    result={'parameter_groups_checked':len(lookup['groups']),'source_float_rectangles_checked':rectangles,
            'source_rectangles_inside_atlas_without_overlap':True,'pixel_exact_crops_checked':sum(len(g['textures']) for g in lookup['groups']),
            'embedded_glb_images_checked':images_checked,'max_glb_rgb_pixel_difference':max_pixel_difference,
            'glb_no_external_image_dependencies':True,'all_mapped_materials_have_basecolor_textures':True,
            'full_game_shader_recreated':False}
    (OUT/'material-lookup-validation.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
    print(json.dumps(result,indent=2))


if __name__=='__main__':
    main()
