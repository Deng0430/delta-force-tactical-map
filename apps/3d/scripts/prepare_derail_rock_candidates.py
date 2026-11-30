"""Create contact sheets of actual decoded source candidates for manual review."""
import json
from pathlib import Path

from project_paths import RESOURCES
from extract_selected_maps import write_json
from inspect_cracked_rock_materials import sheet

ROOT=RESOURCES/'maps/derail';WORK=ROOT/'material-data';OUT=WORK/'rock-preview'


def main():
    OUT.mkdir(exist_ok=True)
    library=json.loads((WORK/'texture-library-hd.json').read_text(encoding='utf-8'))
    candidates=[]
    for item in library['textures']:
        if not(700<=item['record']<1289) or item['format'] not in ('PF_ASTC_6x6','PF_ASTC_8x8'):continue
        image=item['images'][0];red,green,blue,alpha=image['rgba_mean']
        if blue>red*1.3 or green>red*1.45 or red+green+blue<90:continue
        candidates.append({'record':item['record'],'image':image['path'],'decoded_size':item['decoded_size'],
                           'mapping_verified':False,'meaning':'Actual source image, not yet a verified rock material binding'})
    for start in range(0,len(candidates),30):
        batch=candidates[start:start+30]
        sheet([(str(c['record']),WORK/c['image']) for c in batch],OUT/f'colour-candidates-{start//30+1:02}.png',columns=6)
    write_json(OUT/'candidates.json',{'candidates':candidates,'manual_inferred_preview_only':True})
    print('ROCK_CANDIDATE_SHEETS '+str(len(candidates)),flush=True)


if __name__=='__main__':main()
