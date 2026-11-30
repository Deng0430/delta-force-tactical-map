"""Temporary contact sheets for explicitly inferred source-texture selection."""
import argparse
import json
import sys

import numpy as np
from PIL import Image, ImageDraw

sys.dont_write_bytecode = True
from project_paths import RESOURCES

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--map',required=True,choices=('fault','colosseum'))
    args=parser.parse_args();root=RESOURCES/'maps'/args.map;work=root/'material-data'
    library=json.loads((work/'texture-library.json').read_text(encoding='utf-8'))
    maximum=4300 if args.map=='fault' else 1184
    candidates=[]
    for item in library['textures']:
        if item['record']>=maximum or item['slices']!=1 or item['cubemap'] or min(item['decoded_size'])<256:continue
        mean=item['images'][0]['rgba_mean'];r,g,b=mean[:3]
        if max(r,g,b)-min(r,g,b)<10 or (b>=g*1.1 and b>=r*1.1) or r<35:continue
        candidates.append(item)
    out=work/'inspection';out.mkdir(exist_ok=True)
    for start in range(0,len(candidates),80):
        batch=candidates[start:start+80];sheet=Image.new('RGB',(1200,140*((len(batch)+9)//10)),(35,35,35));draw=ImageDraw.Draw(sheet)
        for number,item in enumerate(batch):
            image=Image.open(work/item['images'][0]['path']).convert('RGB');image.thumbnail((116,112))
            x=(number%10)*120;y=(number//10)*140;sheet.paste(image,(x,y))
            draw.text((x+2,y+115),str(item['record']),fill='white')
        sheet.save(out/f'candidates-{start//80+1:02}.png')
    print(json.dumps({'map':args.map,'candidates':len(candidates),'sheets':(len(candidates)+79)//80}),flush=True)
