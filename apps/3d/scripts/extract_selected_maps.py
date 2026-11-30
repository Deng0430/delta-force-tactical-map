"""Extract only plaintext records for the three user-selected map packages.

Encrypted indexes/payloads are not decrypted. Each extracted resource passes
the original compressed or uncompressed entry SHA-1 check. Maps remain isolated.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import shutil
import struct
import tempfile
import time

from extract_plain_game_resources import extract_record, classify
from scan_deltaforce_pak_records import read_record
from project_paths import PROJECT_ROOT, RESOURCES

BACKUP_DIR=RESOURCES/'backup-20261109111225'
BACKUP=BACKUP_DIR/'com.tencent.tmgp.dfm.tar.bak'
MAPS={'derail':{'chunk':99,'label':'断轨','world':'Derail'},
      'fault':{'chunk':127,'label':'断层','world':'Fault'},
      'colosseum':{'chunk':174,'label':'克劳狄斗兽场','world':'Colosseum'}}


def write_json(path,data):
    temporary=path.with_suffix(path.suffix+'.tmp')
    temporary.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
    temporary.replace(path)


def inspect_package(name,optional=False):
    definition=MAPS[name]
    metadata=json.loads((BACKUP_DIR/'resource-offsets.json').read_text(encoding='utf-8'))
    validated=json.loads((BACKUP_DIR/'sequential-resource-records.json').read_text(encoding='utf-8'))
    if metadata['expected_size']!=BACKUP.stat().st_size or validated['mismatches'] or validated['verified_headers_against_readable_indexes']<5888:
        raise ValueError('Archive size or previously cross-checked record layout is invalid.')
    pattern=re.compile(r'/Saved/Puffer/[^/]+_pak-\d+-\d+-pakchunk'+str(definition['chunk'])+('optional' if optional else '')+r'-Android_ASTCClient\.pak$')
    candidates=[p for p in metadata['resources'] if pattern.search(p['name'])]
    if len(candidates)!=1:raise ValueError('One physical main package is required; patch references are not substitutes.')
    pak=candidates[0];records=[];position=0;limit=pak['pak']['index_offset']
    with BACKUP.open('rb') as handle:
        while position<limit:
            record=read_record(handle,pak['offset_data']+position,position,limit)
            record['record']=len(records);records.append(record)
            position+=record['header_size']+record['storage_bytes']
            if len(records)>300000:raise ValueError('Record-count budget exceeded.')
        handle.seek(pak['offset_data']+pak['size_bytes']-1024);tail=handle.read(1024)
    if position!=limit:raise ValueError('Incomplete package-body header traversal.')
    magic=tail.rfind(struct.pack('<I',0x5a6f12e1))
    if magic<0:raise ValueError('Pak footer missing.')
    methods=[tail[pos:pos+32].split(b'\0',1)[0].decode('ascii') for pos in range(magic+44,len(tail)-31,32)]
    result={'map':name,**definition,'optional':optional,'pak':pak['name'],'backup_offset':pak['offset_data'],'pak_bytes':pak['size_bytes'],
            'body_limit':limit,'complete_body_scan':True,'compression_methods':methods,'records':records,
            'encrypted_records':sum(r['encrypted'] for r in records),
            'plaintext_records':sum(not r['encrypted'] and not r['deleted'] for r in records),
            'plaintext_unpacked_bytes':sum(r['unpacked_bytes'] for r in records if not r['encrypted'] and not r['deleted'])}
    return result


def extract_map(pak,directory=None):
    name=pak['map'];directory=RESOURCES/'maps'/name/'plain-main' if directory is None else directory;directory.mkdir(parents=True,exist_ok=True)
    write_json(directory.parent/('pak-records-optional.json' if pak.get('optional') else 'pak-records.json'),pak)
    report_path=directory/'report.json';previous=[]
    if report_path.exists():
        old=json.loads(report_path.read_text(encoding='utf-8'))
        if old['summary']['pak']!=pak['pak']:raise ValueError('Existing extraction belongs to another package.')
        previous=old['records']
    completed={item['record']:item for item in previous if 'error' not in item}
    results=[];started=time.monotonic();reused=0
    def checkpoint(complete=False):
        summary={'map':name,'label':pak['label'],'world':pak['world'],'pak':pak['pak'],
                 'chunk':pak['chunk'],'processed':len(results),'success':sum('error' not in r for r in results),
                 'failures':sum('error' in r for r in results),'expected_plaintext_records':pak['plaintext_records'],
                 'encrypted_records_skipped':pak['encrypted_records'],'encrypted_records_extracted':0,
                 'package_headers':sum(r.get('starts_with_unreal_package_tag',False) for r in results),
                 'export_stream_candidates':sum(r.get('ends_with_unreal_package_tag',False) for r in results),
                 'bytes_extracted':sum(r.get('bytes',0) for r in results),'reused_verified_files':reused,
                 'seconds':round(time.monotonic()-started,1),'plaintext_extraction_complete':complete and not any('error' in r for r in results)}
        write_json(report_path,{'summary':summary,'records':results})
        return summary
    with BACKUP.open('rb') as handle,tempfile.TemporaryDirectory(prefix='decode-',dir=directory.parent) as scratch:
        for record in pak['records']:
            if record['encrypted'] or record['deleted']:continue
            number=record['record'];filename=f"record-{number:05}-{record['offset']:09}.bin";destination=directory/filename
            old=completed.get(number)
            if old and destination.exists():
                if destination.stat().st_size==old['bytes'] and hashlib.sha256(destination.read_bytes()).hexdigest()==old['sha256']:
                    results.append(old);reused+=1;continue
                raise ValueError(f'Refusing to overwrite a changed resource: {destination}')
            if destination.exists():raise ValueError(f'Unknown existing output, refusing overwrite: {destination}')
            method='None' if record['compression_index']==0 else pak['compression_methods'][record['compression_index']-1]
            result={'record':number,'offset':record['offset'],'compression':method}
            try:
                data,hashes=extract_record(handle,pak['backup_offset'],record,method,Path(scratch))
                temporary=destination.with_suffix('.bin.tmp');temporary.write_bytes(data);temporary.replace(destination)
                result.update(output=filename,**classify(data),**hashes)
            except Exception as error:
                result['error']=f'{type(error).__name__}: {error}'
            results.append(result)
            if len(results)%250==0:
                summary=checkpoint();print(json.dumps({'map':name,'processed':len(results),'total':pak['plaintext_records'],'failures':summary['failures'],'seconds':summary['seconds']}),flush=True)
        summary=checkpoint(complete=len(results)==pak['plaintext_records'])
    print('MAP_EXTRACTION_DONE '+json.dumps(summary,ensure_ascii=False),flush=True)
    return summary


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--maps',nargs='+',choices=tuple(MAPS),default=list(MAPS))
    parser.add_argument('--workers',type=int,choices=(1,2,3),default=2)
    args=parser.parse_args();packages=[inspect_package(name) for name in args.maps]
    needed=sum(p['plaintext_unpacked_bytes'] for p in packages)
    free=shutil.disk_usage(RESOURCES).free
    if free<needed*1.2+2*1024**3:raise ValueError(f'Insufficient disk budget: need at least {needed*1.2+2*1024**3:.0f}, free {free}')
    print('PREFLIGHT '+json.dumps({'maps':args.maps,'plaintext_unpacked_bytes':needed,'free_bytes':free,'workers':args.workers}),flush=True)
    with ThreadPoolExecutor(max_workers=args.workers) as pool:summaries=list(pool.map(extract_map,packages))
    path=RESOURCES/'maps'/'extraction-summary.json';write_json(path,{'maps':summaries,'raw_archive_modified':False,'keys_used':False})
    if any(not s['plaintext_extraction_complete'] for s in summaries):raise SystemExit(1)


if __name__=='__main__':main()
