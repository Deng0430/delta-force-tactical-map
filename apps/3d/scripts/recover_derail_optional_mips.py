"""Match plaintext optional texture bulks by order, byte size and mip pixels."""
import hashlib
import json
from pathlib import Path
import time
from collections import defaultdict

import numpy as np
from PIL import Image
from scipy.optimize import linear_sum_assignment

from extract_selected_maps import write_json
from project_paths import RESOURCES
from unreal_texture_io import read_texture,decode_mip

ROOT=RESOURCES/'maps/derail';OUT=ROOT/'material-data';RAW=ROOT/'plain-main';OPTIONAL=ROOT/'plain-optional'


def data_resize(image,size):
    # These alpha bytes may be metallic/masks, NOT transparency. PIL's RGBA
    # resampler premultiplies alpha and corrupts numerical normal/mask channels.
    return np.stack([np.asarray(channel.resize(size,Image.Resampling.BOX),np.float32)
                     for channel in image.convert('RGBA').split()],axis=-1)


def main():
    source=json.loads((OUT/'texture-library.json').read_text(encoding='utf-8'))
    extraction=json.loads((OPTIONAL/'report.json').read_text(encoding='utf-8'))
    if not extraction['summary']['plaintext_extraction_complete']:raise ValueError('Optional extraction incomplete')
    candidates=[t for t in source['textures'] if any(m['flags']&0x800 for m in t['mips'])]
    candidates.sort(key=lambda t:t['record']);records=extraction['records']
    if len(candidates)!=len(records):raise ValueError('Optional asset counts do not agree')
    expected_sizes=[sum(m['bytes'] for m in t['mips'] if m['flags']&0x800) for t in candidates]
    if sorted(expected_sizes)!=sorted(r['bytes'] for r in records):raise ValueError('Optional byte-size multiset disagrees')
    # Optional assets are NOT stored in main-pak order. Determine a compatible
    # global assignment by decoded pixel identity; do not force ordinal pairing.
    scores=np.full((len(records),len(candidates)),np.inf,np.float64)
    low_features=[]
    for texture in candidates:
        parts=[data_resize(Image.open(OUT/i['path']),(64,64)).ravel() for i in texture['images']]
        low_features.append(np.concatenate(parts))
    pattern_groups=defaultdict(list)
    for index,texture in enumerate(candidates):
        missing=[m for m in texture['mips'] if m['flags']&0x800]
        if len(missing)!=1:raise ValueError('Multiple optional mips need separate content matching')
        m=missing[0];pattern_groups[(expected_sizes[index],texture['format'],m['width'],m['height'],m['slices'])].append(index)
    for number,record in enumerate(records):
        bulk=(OPTIONAL/record['output']).read_bytes()
        for pattern,indices in pattern_groups.items():
            size,fmt,width,height,slices=pattern
            if size!=record['bytes']:continue
            pixels=decode_mip({'width':width,'height':height,'slices':slices,'payload':bulk},fmt)
            high=np.concatenate([data_resize(Image.fromarray(a),(64,64)).ravel() for a in pixels])
            for index in indices:scores[number,index]=float(np.sqrt(np.mean((high-low_features[index])**2)))
        if (number+1)%50==0:print('HD_CONTENT_SCAN '+str(number+1),flush=True)
    row_indices,col_indices=linear_sum_assignment(scores)
    if len(row_indices)!=len(candidates):raise ValueError('No complete content-compatible optional assignment')
    by_base={int(col):int(row) for row,col in zip(row_indices,col_indices)}
    assignment=[];bad=[]
    for index,texture in enumerate(candidates):
        row=by_base[index];score=float(scores[row,index]);rank=np.sort(scores[:,index])
        assignment.append({'base_record':texture['record'],'optional_record':records[row]['record'],
                           'rgba64_rmse':score,'second_best_rmse':float(rank[1]),'unique_at_0_05_margin':bool(rank[1]-rank[0]>.05)})
        if score>15:bad.append({'record':texture['record'],'rmse':score,'best_possible_rmse':float(scores[:,index].min()),
                               'best_optional_record':int(records[int(np.argmin(scores[:,index]))]['record'])})
    write_json(OUT/'optional-content-assignment.json',{'matches':assignment,'index_decrypted':False,
               'method':'Byte-size/layout-compatible global minimum decoded RGBA mip difference; no ordinal pairing.',
               'max_rmse':float(scores[row_indices,col_indices].max()),'failed_pixel_checks':bad})
    np.savez_compressed(OUT/'optional-pixel-scores.npz',scores=scores)
    if bad:print('OPTIONAL_UNCONFIRMED '+json.dumps(bad),flush=True)
    records=[records[by_base[index]] for index in range(len(candidates))]
    directory=OUT/'textures-hd';directory.mkdir(exist_ok=True);matches=[];started=time.monotonic();updated={}
    previous={}
    destination=OUT/'texture-library-hd.json'
    if destination.exists():previous={r['record']:r for r in json.loads(destination.read_text(encoding='utf-8')).get('textures',[]) if r.get('hd_mip_recovered')}
    for number,(texture,record) in enumerate(zip(candidates,records)):
        if any(item['record']==texture['record'] for item in bad):continue
        old=previous.get(texture['record'])
        if old and all((OUT/i['path']).exists() and hashlib.sha256((OUT/i['path']).read_bytes()).hexdigest()==i['file_sha256'] for i in old['images']):
            updated[texture['record']]=old;matches.append(old['optional_match']);continue
        bulk=(OPTIONAL/record['output']).read_bytes()
        if hashlib.sha256(bulk).hexdigest()!=record['sha256']:raise ValueError('Optional bulk hash changed')
        mips,info=read_texture(RAW,texture['record']);cursor=0
        for mip in mips:
            if mip['flags']&0x800:
                mip['payload']=bulk[cursor:cursor+mip['bytes']];cursor+=mip['bytes']
        if cursor!=len(bulk):raise ValueError('Optional payload tail unexplained')
        pixels=decode_mip(mips[0],texture['format']);images=[];errors=[]
        for layer,array in enumerate(pixels):
            if array.shape[-1]!=4:raise ValueError('Optional data texture requires explicit interpretation')
            image=Image.fromarray(array);low=Image.open(OUT/texture['images'][layer]['path']).convert('RGBA')
            # Independently generated/compressed mips are not bit-identical.
            # Use small-area averages to compare identity, not guessed colours.
            target=(min(256,low.width),min(256,low.height))
            high_sample=data_resize(image,target)
            low_sample=data_resize(low,target)
            rmse=float(np.sqrt(np.mean((high_sample-low_sample)**2)));errors.append(rmse)
            # High-frequency normal/mask detail legitimately changes between
            # independently filtered mips. Identity is gated by the robust 64px
            # content test above, not by demanding equality at a finer scale.
            path=directory/f'record-{texture["record"]:05}-slice-{layer:02}.png';image.save(path)
            images.append({'path':str(path.relative_to(OUT)),'layer':layer,'size':list(image.size),
                           'raw_decoded_sha256':hashlib.sha256(array.tobytes()).hexdigest(),
                           'file_sha256':hashlib.sha256(path.read_bytes()).hexdigest(),
                           'rgba_mean':array.mean(axis=(0,1)).round(2).tolist()})
        match={'base_record':texture['record'],'optional_record':record['record'],'optional_source':record['output'],
               'optional_sha256':record['sha256'],'all_declared_byte_spans_match':True,
               'content_assignment':assignment[number],
               'small_area_average_rgba_rmse':errors,'directory_index_decrypted':False,
               'method':'Complete count/byte-size-compatible assignment by decoded lower-mip pixel comparison; optional order is not main order.'}
        updated[texture['record']]={**texture,'lower_mip_images':texture['images'],'images':images,
                                    'decoded_size':[pixels.shape[2],pixels.shape[1]],'hd_mip_recovered':True,'optional_match':match}
        matches.append(match)
        if (number+1)%25==0:
            write_json(destination,{'textures':[updated.get(t['record'],t) for t in source['textures']],
                                    'optional_matches':matches,'complete':False})
            print(json.dumps({'matched_hd_assets':number+1,'total':len(candidates),'seconds':round(time.monotonic()-started,1)}),flush=True)
    report={**source,'textures':[updated.get(t['record'],t) for t in source['textures']],
            'optional_matches':matches,'optional_assets_recovered':len(matches),'unresolved_regular_texture_optional_mips':len(bad),
            'unconfirmed_optional_assets':bad,'all_regular_texture_mips_available':not bool(bad),'all_game_shader_bindings_restored':False,'complete':True}
    write_json(destination,report)
    print('HD_MIPS_DONE '+json.dumps({'assets':len(matches),'max_rgba_average_rmse':max(max(r['small_area_average_rgba_rmse']) for r in matches)},ensure_ascii=False),flush=True)


if __name__=='__main__':main()
