"""Assert real gutter pixels join source terrain tiles without color seams."""
import json
from pathlib import Path
from PIL import Image

root=Path(__file__).resolve().parents[1]/'public/scene/trench'
top=json.loads((root/'manifest.json').read_text('utf-8'))
scene=json.loads((root/top['geometry']['streamingUrl']).read_text('utf-8'))
tiles={(t['x'],t['z']):t for t in scene['terrain']}
count=0
for (x,z),tile in tiles.items():
    with Image.open(root/scene['textures'][tile['id']]['url']) as image:
        a=image.convert('RGBA')
    for key,axis in [((x+128,z),1),((x,z+128),0)]:
        other=tiles.get(key)
        if not other:continue
        with Image.open(root/scene['textures'][other['id']]['url']) as image:
            b=image.convert('RGBA')
        if axis==1:
            assert a.height==b.height,(tile['id'],other['id'])
            edge_a=a.crop((a.width-4,0,a.width,a.height))
            edge_b=b.crop((0,0,4,b.height))
        else:
            assert a.width==b.width,(tile['id'],other['id'])
            edge_a=a.crop((0,a.height-4,a.width,a.height))
            edge_b=b.crop((0,0,b.width,4))
        assert edge_a.tobytes()==edge_b.tobytes(),(tile['id'],other['id'])
        edge_a.close();edge_b.close();b.close()
        count+=1
    a.close()
assert count==180
print('PASS 180 real source terrain tile edges share identical gutter texels (no repeated-edge color seams)',flush=True)
