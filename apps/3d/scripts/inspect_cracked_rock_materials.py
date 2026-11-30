"""Inventory/decode bounded rock-material candidates from plaintext resources.

Anonymous images are not assigned to rocks just because they look like stone.
This inventory preserves source hashes, decoded pixels and parameter IDs.
"""
import json
from pathlib import Path
import struct

import numpy as np
from PIL import Image, ImageDraw

from inspect_cracked_atlas_parameters import walk
from recover_cracked_ground_materials import texture, pixels, source


BASE = Path(__file__).resolve().parents[1]
OUT = BASE / 'resources/cracked-rock-material-work'
WORK = BASE / 'resources/cracked-material-work'


def sheet(paths, destination, columns=6):
    width, height = 160, 180
    result = Image.new('RGB', (columns * width, ((len(paths) + columns - 1) // columns) * height), '#202020')
    draw = ImageDraw.Draw(result)
    for i, (label, path) in enumerate(paths):
        image = Image.open(path).convert('RGB')
        image.thumbnail((width, 160))
        x, y = (i % columns) * width, (i // columns) * height
        result.paste(image, (x, y))
        draw.text((x + 5, y + 163), label, fill='white')
    result.save(destination)


def main():
    OUT.mkdir(exist_ok=True)
    (OUT / 'textures').mkdir(exist_ok=True)
    inspection = json.loads((WORK / 'source-inspection.json').read_text())
    records = sorted({int(t['source'].split('-')[1]) for t in inspection['texture_records']
                      if 580 <= int(t['source'].split('-')[1]) <= 741})
    decoded, failed, contact = [], [], []
    for record in records:
        try:
            mips, info = texture(record)
            mip = next(m for m in mips if m['payload'] is not None)
            image = pixels(mip, info['format'])[0]
            path = OUT / 'textures' / f'record-{record:05}.png'
            Image.fromarray(image).save(path)
            info.update(decoded_size=list(image.shape[:2][::-1]), relative_png=str(path.relative_to(OUT)))
            decoded.append(info)
            contact.append((str(record), path))
        except (ValueError, AssertionError, StopIteration, KeyError, struct.error) as error:
            failed.append(dict(record=record, error=str(error)))
    sheet(contact, OUT / 'rock-texture-candidates.png')
    parameters = json.loads((WORK / 'material-instances-numeric-parameters.json').read_text())
    materials = []
    for record in range(833, 856, 2):
        data = source(record).read_bytes()
        fields = walk(data)
        materials.append(dict(record=record, fields=fields,
                              parsed=next((m for m in parameters['materials'] if m['source'].startswith(f'record-{record:05}-')), None)))
    (OUT / 'rock-candidate-inspection.json').write_text(json.dumps(dict(textures=decoded, failures=failed, materials=materials), indent=2), encoding='utf-8')
    print(json.dumps(dict(decoded_textures=len(decoded), failures=failed,
                          new_textures=[(t['source'], t['decoded_size']) for t in decoded if int(t['source'].split('-')[1]) < 660]), indent=2))


if __name__ == '__main__':
    main()
