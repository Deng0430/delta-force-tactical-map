"""Recover a selected map's CDLOD heightfield with byte and seam validation.

Record associations follow the observed lexical asset group. Every payload
span and shared edge must agree. Stored bounds are checked where meaningful;
native-hole patches are explicitly deferred until the hole mask is understood.
Missing or encrypted data is reported, never replaced with invented heights.
"""
import argparse
import collections
import hashlib
import json
import struct

import numpy as np

from extract_selected_maps import MAPS,write_json
from project_paths import RESOURCES
from inspect_cracked_detail import component_matrix


def load_bulk(raw,record):
    files=list(raw.glob(f'record-{record:05}-*.bin'))
    if len(files)!=1:raise ValueError(f'Plaintext bulk record {record} is missing or ambiguous.')
    data=files[0].read_bytes()
    if len(data)<24:raise ValueError('Short bulk record.')
    flags,count,size,offset=struct.unpack_from('<IIIq',data)
    if flags!=64 or count!=size or len(data)!=size+24 or data[-4:]!=b'\xc1\x83\x2a\x9e':raise ValueError('Unsupported bulk envelope.')
    return data[20:-4],files[0].name


def recover(root,preserve_bound_disagreements=False,*,named_pc=False):
    raw=root if named_pc else root/'plain-main'
    source=root/'source-data';source.mkdir(parents=True,exist_ok=True)
    if named_pc:
        metadata=json.loads((root/'scene-packages.json').read_text(encoding='utf-8'))
        named=json.loads((root/'extraction-manifest.json').read_text(encoding='utf-8'))
        extraction={'records':[{'record':v['path'],'output':v['file'],'bytes':v['bytes']}
                    for v in named.values() if '/landscapecdlod/asset/' in v['path'].lower() and v['path'].endswith('.uexp')]}
        def bulk_loader(_,asset):
            info=named[asset.casefold()];data=(root/info['file']).read_bytes()
            if hashlib.sha256(data).hexdigest()!=info['sha256']:raise ValueError('Named PC height payload hash changed.')
            if len(data)<24:raise ValueError('Short named PC bulk record.')
            flags,count,size,offset=struct.unpack_from('<IIIq',data)
            if flags!=64 or count!=size or len(data)!=size+24 or data[-4:]!=b'\xc1\x83\x2a\x9e':raise ValueError('Unsupported named PC bulk envelope.')
            return data[20:-4],info['path']
    else:
        metadata=json.loads((raw/'package-metadata.json').read_text(encoding='utf-8'))
        extraction=json.loads((raw/'report.json').read_text(encoding='utf-8'))
        bulk_loader=load_bulk
    components=[]
    for package in metadata['packages']:
        for number,export in enumerate(package['exports'],1):
            if export['class']=='/Script/Landscape.CDLODComponent':components.append((package,number,export))
    if len(components)!=1:raise ValueError(f'Expected one source CDLOD component, found {len(components)}.')
    package,component_index,component=components[0]
    properties={p['name']:p.get('value') for p in component['properties']}
    bias=properties['HeightBiasInLocalSpace'];scale=properties['HeightScaleInLocalSpace']
    component_scale=properties.get('RelativeScale3D')
    # Height samples live in component-local units. Fault has Z scale 200,
    # whereas Derail/Cracked use 100. Preserve the serialized Z transform
    # instead of rejecting it or silently flattening the actual terrain.
    if (scale<=0 or not isinstance(component_scale,list) or len(component_scale)!=3
            or component_scale[:2]!=[100,100] or not np.isfinite(component_scale).all()
            or component_scale[2]<=0):raise ValueError('Unsupported component scale.')
    candidates=[]
    for item in extraction['records']:
        if 'error' in item or item.get('starts_with_unreal_package_tag') or not 124<item['bytes']<8*1024*1024:continue
        with (raw/item['output']).open('rb') as handle:prefix=handle.read(68)
        if len(prefix)<68:continue
        flags,count,size,_=struct.unpack_from('<IIIq',prefix)
        if flags!=64 or count!=size or item['bytes']!=size+24:continue
        table=struct.unpack_from('<6Q',prefix,20)
        if table[:3]!=(48,52,100) or table[4]!=100+table[3] or table[3]%96 or size!=table[4]+table[5]:continue
        header,filename=bulk_loader(raw,item['record'])
        nodes_i=np.frombuffer(header,dtype='<i4',count=table[3]//4,offset=100).reshape(-1,24)
        nodes_f=np.frombuffer(header,dtype='<f4',count=table[3]//4,offset=100).reshape(-1,24)
        depth=int(nodes_i[:,20].max())
        if depth>8 or len(nodes_i)!=(4**(depth+1)-1)//3:continue
        expected={lod:4**(depth-lod) for lod in range(depth+1)}
        if dict(collections.Counter(nodes_i[:,20].tolist()))!=expected:continue
        candidates.append((item['record'],filename,nodes_i.copy(),nodes_f.copy(),depth,header[table[4]:]))
    if len(candidates)!=1:raise ValueError(f'Expected one structurally validated CDLOD table, found {len(candidates)}.')
    header_record,header_source,nodes_i,nodes_f,depth,hole_payload=candidates[0]
    if named_pc:
        from extract_pc_trench import source_path
        expected_header=source_path(properties['HeaderAsset'])+'.uexp'
        if header_record.casefold()!=expected_header.casefold():raise ValueError('PC CDLOD component references a different named header.')
        coarse_record=source_path(properties['CoarseHeightmapAsset'])+'.uexp'
        asset_directory=expected_header.rsplit('/',1)[0]
    else:coarse_record=header_record-2
    coarse,coarse_source=bulk_loader(raw,coarse_record)
    maximum=properties['HeightmapAssetMaxIndex'];fine={};fine_sources={}
    for x in range(maximum[0]+1):
        for y in range(maximum[1]+1):
            index=x*(maximum[1]+1)+y
            fine_record=asset_directory+f'/CDLODAsset_Heightmap_x{x}_y{y}.uexp' if named_pc else header_record+2+index*2
            payload,filename=bulk_loader(raw,fine_record)
            fine[x,y]=payload;fine_sources[f'{x},{y}']=filename
    leaves=nodes_i[:,20]==0
    leaf_nodes=nodes_f[leaves]
    starts=np.column_stack([leaf_nodes[:,5]-leaf_nodes[:,8]+leaf_nodes[:,12],
                            leaf_nodes[:,6]-leaf_nodes[:,9]+leaf_nodes[:,13]])
    ends=starts+leaf_nodes[:,14:16]-1
    minx,miny=map(round,starts.min(axis=0).tolist());maxx,maxy=map(round,ends.max(axis=0).tolist())
    width,height=maxx-minx,maxy-miny
    if min(width,height)<=0 or (width+1)*(height+1)>20_000_000:raise ValueError('Terrain size outside bounded recovery budget.')
    position=properties.get('LandscapePositionAndSize')
    if position is None:
        if not named_pc:raise ValueError('Missing source landscape bounds.')
        # PC Retrowar omits this optional/default field. Use the actual quadtree
        # coverage, not invented bounds or a mobile map's dimensions.
        position_source='Named PC quadtree leaf coverage; optional LandscapePositionAndSize not serialized'
    else:
        if not np.allclose(position,[minx*100,miny*100,width*100,height*100],atol=.1):raise ValueError('Landscape bounds do not match the source quadtree.')
        position_source='Serialized LandscapePositionAndSize cross-checked against quadtree'
    shape=(height+1,width+1)
    sums=np.zeros(shape,np.float64);coverage=np.zeros(shape,np.uint8)
    low=np.full(shape,np.inf,np.float32);high=np.full(shape,-np.inf,np.float32)
    spans=collections.defaultdict(list);overshoots=[];extrema_errors=[];bound_checks=[];payload_bytes=0
    hole_bound_checks_deferred=[];degenerate_corners=[];bound_disagreements=[]
    for index,(n,f) in enumerate(zip(nodes_i,nodes_f)):
        children,parent,lod=n[:4],int(n[4]),int(n[20])
        if lod:
            if not np.all((children>=0)&(children<len(nodes_i))) or any(nodes_i[c,4]!=index or nodes_i[c,20]!=lod-1 for c in children):raise ValueError('Invalid child-parent relationship.')
        elif not np.all(children==-1):raise ValueError('Unexpected leaf children.')
        if index and not 0<=parent<index:raise ValueError('Invalid parent index.')
        rx,ry,w,h=map(int,f[12:16])
        if list(f[12:16])!=[rx,ry,w,h] or not 1<=w<=33 or not 1<=h<=33:raise ValueError('Invalid height-patch rectangle.')
        key='coarse' if lod>=3 else (int(n[18]),int(n[19]));payload=coarse if key=='coarse' else fine[key]
        offset=int(n[16]);size=(w+2)*(h+2)*4
        if not 0<=offset<=len(payload)-size:raise ValueError('Height patch outside payload.')
        spans[key].append((offset,size));payload_bytes+=size
        pixels=np.frombuffer(payload,dtype=np.uint8,count=size,offset=offset).reshape(h+2,w+2,4)[1:-1,1:-1]
        valid=np.any(pixels!=0,axis=-1)
        if not np.any(valid):raise ValueError('Height patch contains no source samples.')
        encoded=pixels[:,:,0].astype(np.uint16)*256+pixels[:,:,1]
        values=(encoded.astype(np.float64)-32768)/(128*scale)+bias
        observed_min,observed_max=float(values[valid].min()),float(values[valid].max())
        stored_min,stored_max=map(float,f[21:23])
        hole_pointer=int(n[17])
        if hole_pointer>=0:
            if hole_pointer%2048 or hole_pointer+2048>len(hole_payload)*8:
                raise ValueError('Native hole bitmap reference outside preserved payload.')
        # Native hole patches have bounds of the surviving surface, not
        # necessarily all raw height samples. Do not invent a mask merely to
        # force extrema equality: preserve heights and label that check deferred.
        deferred=hole_pointer>=0
        degenerate=(lod==0 and w==h==1 and stored_min==stored_max==0)
        bound_check={'node':index,'lod':lod,'patch_size':[w,h],'hole_pointer':hole_pointer,
                     'stored':[stored_min,stored_max],'decoded':[observed_min,observed_max],
                     'difference':max(abs(stored_min-observed_min),abs(stored_max-observed_max))}
        if lod==0 and bound_check['difference']>.025:
            bound_check['maximum_sample_xy']=list(map(int,np.unravel_index(np.argmax(values),values.shape)[::-1]))
            if min(w,h)>1:bound_check['decoded_without_positive_overlap_edge']=[float(values[:-1,:-1].min()),float(values[:-1,:-1].max())]
        if deferred:hole_bound_checks_deferred.append(bound_check)
        elif not degenerate:overshoots.append(max(stored_min-observed_min,observed_max-stored_max,0))
        if not deferred and not degenerate and (
                (lod==0 and bound_check['difference']>.025)
                or max(stored_min-observed_min,observed_max-stored_max,0)>.02):
            bound_disagreements.append(bound_check)
        if lod==0:
            if not deferred and not degenerate:
                extrema_errors.append(bound_check['difference']);bound_checks.append(bound_check)
            x0=float(f[5]-f[8]+rx);y0=float(f[6]-f[9]+ry)
            if abs(x0-round(x0))>1e-5 or abs(y0-round(y0))>1e-5:raise ValueError('Nonintegral source sample positions.')
            ix,iy=round(x0)-minx,round(y0)-miny
            if not(0<=ix and ix+w<=width+1 and 0<=iy and iy+h<=height+1) or not valid.all():raise ValueError('Invalid or missing leaf samples.')
            if degenerate:
                if ix not in (0,width) or iy not in (0,height):raise ValueError('Unexpected degenerate patch away from the terrain corners.')
                degenerate_corners.append({**bound_check,'grid_xy':[ix,iy]})
            region=np.s_[iy:iy+h,ix:ix+w];sums[region]+=values;coverage[region]+=1
            low[region]=np.minimum(low[region],values);high[region]=np.maximum(high[region],values)
    for key,intervals in spans.items():
        end=0
        for offset,size in sorted(intervals):
            if offset!=end:raise ValueError('Unexplained gap/overlap in height payload.')
            end=offset+size
        if end!=len(coarse if key=='coarse' else fine[key]):raise ValueError('Unaccounted payload tail.')
    if not coverage.all():raise ValueError('Terrain has uncovered samples; no artificial fill is allowed.')
    for corner in degenerate_corners:
        ix,iy=corner['grid_xy']
        if coverage[iy,ix]<2:raise ValueError('Degenerate corner sample lacks an independent adjacent-patch cross-check.')
    seam_error=float(np.max(high-low));quantisation=1/(128*scale)
    if seam_error>max(.0021,quantisation):raise ValueError('Source height samples disagree on shared edges; recovery rejected.')
    if bound_disagreements and not preserve_bound_disagreements:
        raise ValueError('Height samples fail seam/stored-bound checks: '+json.dumps({
            'seam_error':seam_error,'max_overshoot':max(overshoots),'max_leaf_extrema_error':max(extrema_errors),
            'local_quantisation_step':quantisation,'bad_leaf_count':sum(c['difference']>.025 for c in bound_checks),
            'bad_leaf_sizes':dict(collections.Counter(str(c['patch_size']) for c in bound_checks if c['difference']>.025)),
            'worst_leaves':sorted(bound_checks,key=lambda c:c['difference'],reverse=True)[:8]}))
    heightfield=(sums/coverage).astype(np.float32)
    convert=np.diag([.01,-.01,.01,1]);local_reflection=np.diag([1,-1,1,1])
    matrix=convert@component_matrix(package,component_index)@local_reflection
    destination=source/'terrain-heightfield.npz'
    if destination.exists():
        with np.load(destination,allow_pickle=False) as old:
            if not np.array_equal(old['height_m'],heightfield):raise ValueError('Existing recovered terrain differs; refusing overwrite.')
    else:np.savez_compressed(destination,height_m=heightfield,coverage=coverage,x_m=np.arange(minx,maxx+1,dtype=np.float32),
                             y_ue_m=np.arange(miny,maxy+1,dtype=np.float32),matrix_blender=matrix)
    if hole_payload:
        np.savez_compressed(source/'terrain-native-hole-data.npz',packed_bytes=np.frombuffer(hole_payload,np.uint8),
                            nodes_int=nodes_i,nodes_float=nodes_f)
    report={'source_component_record':package.get('record',package.get('asset_path')),'header_record':header_record,'header_source':header_source,
            'coarse_source':coarse_source,'fine_sources':fine_sources,'width_m':width,'height_m':height,
            'local_bounds_m':[minx,miny,maxx,maxy],'matrix_blender':matrix.tolist(),'source_sample_spacing_m':1,
            'serialized_component_scale':component_scale,'height_values_space':'component local; apply matrix_blender for world metres',
            'grid_shape':list(shape),'sample_count':int(heightfield.size),'min_height_m':float(heightfield.min()),'max_height_m':float(heightfield.max()),
            'quadtree_nodes':len(nodes_i),'leaf_count':int(leaves.sum()),'quadtree_depth':depth,
            'complete_sample_coverage':True,'height_payload_bytes_accounted_for':payload_bytes,'all_payload_spans_verified':True,
            'max_shared_edge_height_difference_m':seam_error,'max_height_bounds_overshoot_m':max(overshoots),
            'max_leaf_extrema_error_m':max(extrema_errors),'height_bias_local':bias,'height_scale_local':scale,
            'stored_bounds_verified_for_nonhole_nondegenerate_patches':not bool(bound_disagreements),
            'nonhole_stored_bound_disagreements':bound_disagreements,
            'bound_disagreement_policy':'Original decoded samples preserved unchanged; discrepancies are NOT corrected, clamped or declared validated.',
            'hole_patch_bound_checks_deferred':hole_bound_checks_deferred,
            'degenerate_corner_samples_verified_by_shared_edge':degenerate_corners,
            'native_hole_payload_bytes_preserved':len(hole_payload),'native_hole_node_count':int(np.sum(nodes_i[:,17]>=0)),
            'terrain_holes_restored':not bool(hole_payload),
            'terrain_hole_note':'Nonempty native hole data is preserved separately, not interpreted as arbitrary missing surface patches.' if hole_payload else 'No native hole payload.',
            'bounds_source':position_source,'source_platform':'PC' if named_pc else 'Android',
            'payload_association':'Verified named PC Pak paths and component references' if named_pc else 'Observed lexical record group',
            'invented_heights':False,'whole_game_level_complete':False}
    write_json(source/'terrain-recovery-report.json',report);return report


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--map',required=True,choices=tuple(MAPS))
    parser.add_argument('--preserve-bound-disagreements',action='store_true',help='Keep original decoded height samples with explicit unresolved-bound warnings; never invent/clamp heights.')
    args=parser.parse_args()
    root=RESOURCES/'maps'/args.map
    try:report=recover(root,args.preserve_bound_disagreements)
    except (ValueError,KeyError,IndexError,StopIteration,struct.error) as error:
        write_json(root/'source-data'/'terrain-recovery-failure.json',{'map':args.map,'error':str(error),'invented_heights':False})
        raise
    failure=root/'source-data'/'terrain-recovery-failure.json'
    if failure.exists():
        historical=json.loads(failure.read_text(encoding='utf-8'))
        historical.update(status='recovered_with_documented_bound_disagreements' if report['nonhole_stored_bound_disagreements'] else 'resolved',
                          resolved_by='terrain-recovery-report.json',current_recovery_successful=True)
        write_json(failure,historical)
    summary={k:v for k,v in report.items() if k not in ('fine_sources','hole_patch_bound_checks_deferred','degenerate_corner_samples_verified_by_shared_edge','nonhole_stored_bound_disagreements')}
    summary.update(hole_bound_checks_deferred_count=len(report['hole_patch_bound_checks_deferred']),
                   nonhole_bound_disagreements_count=len(report['nonhole_stored_bound_disagreements']))
    print('TERRAIN_RECOVERED '+json.dumps(summary,ensure_ascii=False),flush=True)


if __name__=='__main__':main()
