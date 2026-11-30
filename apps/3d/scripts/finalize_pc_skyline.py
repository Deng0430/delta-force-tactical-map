"""Register the validated Skyline pair and mark generated cache as replaceable."""
import hashlib
import json
from pc_skyline_common import ROOT,EXPORT
from project_paths import PROJECT_ROOT,RESOURCES


def main():
    files=[]
    for suffix,validation in (('.blend','blend-validation-report.json'),('.glb','glb-validation-report.json')):
        path=EXPORT/('skyline-pc-textured'+suffix)
        report=json.loads((EXPORT/validation).read_text('utf-8'))
        assert report['no_external_file_dependencies']
        with path.open('rb') as handle:digest=hashlib.file_digest(handle,'sha256').hexdigest()
        assert report['sha256']==digest and report['bytes']==path.stat().st_size
        files.append(dict(relative_path=path.relative_to(PROJECT_ROOT).as_posix(),bytes=path.stat().st_size,sha256=digest))
    registry=dict(source_platform='PC',map='天际港',files=files,catalog_files=[files[0]['relative_path']],
                  validation_reports=[(EXPORT/n).relative_to(PROJECT_ROOT).as_posix() for n in
                                      ('blend-validation-report.json','glb-validation-report.json')])
    (RESOURCES/'pc-skyline-models-20261112.json').write_text(json.dumps(registry,ensure_ascii=False,indent=2),encoding='utf-8')
    path=ROOT/'extraction-manifest.json';manifest=json.loads(path.read_text('utf-8'))
    for entry in manifest.values():
        if entry['file'].startswith('raw/'):
            entry['reextractable_after_validated_cache_cleanup']=True
    path.write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
    print('SKYLINE_REGISTERED',[(f['relative_path'],f['bytes']) for f in files],flush=True)


if __name__=='__main__':main()
