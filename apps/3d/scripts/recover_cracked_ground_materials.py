"""Recover Cracked terrain textures/placement from already-plaintext resources.

This only reads the local backup. It does not decrypt asset headers, run game
code, or modify either approved Blender project. Numeric asset-header names
remain unknown; image/patch associations must be checked before scene use.
"""
import collections
import hashlib
import json
from pathlib import Path
import re
import struct

import numpy as np
from PIL import Image, ImageDraw
import texture2ddecoder

from inspect_cracked_atlas_parameters import walk
from read_plain_unreal_packages import read_package, read_properties


BASE = Path(__file__).resolve().parents[1]
RAW = BASE / 'resources/backup-20261109111225/plain-chunk82'
OUT = BASE / 'resources/cracked-ground-work'


def source(record):
    matches = list(RAW.glob(f'record-{record:05}-*.bin'))
    if len(matches) != 1:
        raise ValueError(f'Expected one plaintext source for {record}')
    return matches[0]


def texture(record):
    path = source(record)
    data = path.read_bytes()
    matches = list(re.finditer(rb'PF_[A-Za-z0-9_]+\x00', data))
    if len(matches) != 1:
        raise ValueError(f'Expected one texture platform payload: {record}')
    match = matches[0]
    fmt = match.group()[:-1].decode()
    width, height, slices, length = struct.unpack_from('<4i', data, match.start() - 16)
    if not (1 <= width <= 8192 and 1 <= height <= 8192 and 1 <= slices <= 32 and length == len(match.group())):
        raise ValueError('Unsupported platform dimensions')
    first, count = struct.unpack_from('<2i', data, match.end())
    if not (0 <= first < 16 and 1 <= count <= 16):
        raise ValueError('Invalid mip count')
    cursor = match.end() + 8
    mips = []
    for index in range(count):
        cooked, flags, elements, disk_bytes, offset = struct.unpack_from('<4iq', data, cursor)
        cursor += 24
        if cooked != 1 or not 0 < elements <= 128 * 1024 * 1024 or disk_bytes != elements:
            raise ValueError('Unsupported bulk header')
        payload = None
        if flags & 0x40:
            payload = data[cursor:cursor + elements]
            if len(payload) != elements:
                raise ValueError('Inline mip outside record')
            cursor += elements
        x, y, z = struct.unpack_from('<3i', data, cursor)
        cursor += 12
        if not (1 <= x <= width and 1 <= y <= height and z == slices):
            raise ValueError(f'Mip dimensions disagree: {record}, {(x,y,z)}')
        if fmt.startswith('PF_ASTC_'):
            bx, by = map(int, fmt[8:].split('x'))
            expected = ((x + bx - 1) // bx) * ((y + by - 1) // by) * 16 * z
        elif fmt == 'PF_ETC2_RGBA':
            expected = ((x + 3) // 4) * ((y + 3) // 4) * 16 * z
        else:
            expected = x * y * z * {'PF_G8': 1, 'PF_G16': 2, 'PF_B8G8R8A8': 4}[fmt]
        if expected != elements:
            raise ValueError(f'Mip byte count mismatch: {record}')
        if index:
            minimum = 1
            if fmt.startswith('PF_ASTC_') or fmt == 'PF_ETC2_RGBA':
                minimum = 4
            expected_xy = (max(minimum, mips[-1]['width'] // 2), max(minimum, mips[-1]['height'] // 2))
            # Cooked compressed tail mips can retain 4x4 logical dimensions.
            regular_xy = (max(1, mips[-1]['width'] // 2), max(1, mips[-1]['height'] // 2))
            if (x, y) not in (expected_xy, regular_xy):
                raise ValueError(f'Unexpected mip progression: {record}, {index}, {(x,y)}')
        mips.append(dict(width=x, height=y, slices=z, flags=flags, bytes=elements,
                         serialized_offset=offset, payload=payload))
    external = [m for m in mips if m['payload'] is None and not m['flags'] & 0x800]
    bulk_name = None
    if external:
        bulk = source(record - 1)
        contents = bulk.read_bytes()
        if len(contents) != sum(m['bytes'] for m in external):
            raise ValueError('External mip resource size mismatch')
        cursor = 0
        for mip in external:
            mip['payload'] = contents[cursor:cursor + mip['bytes']]
            cursor += mip['bytes']
        bulk_name = bulk.name
    return mips, dict(source=path.name, source_sha256=hashlib.sha256(data).hexdigest(),
                      external_bulk=bulk_name, format=fmt, width=width, height=height,
                      slices=slices, first_mip=first,
                      mips=[{k: v for k, v in m.items() if k != 'payload'} for m in mips])


def pixels(mip, fmt):
    w, h, z = mip['width'], mip['height'], mip['slices']
    payload = mip['payload']
    if payload is None:
        raise ValueError('Requested missing optional mip')
    if fmt == 'PF_G8':
        return np.frombuffer(payload, np.uint8).reshape(z, h, w, 1).copy()
    if fmt == 'PF_G16':
        return np.frombuffer(payload, np.uint8).reshape(z, h, w, 2).copy()
    if fmt == 'PF_B8G8R8A8':
        return np.frombuffer(payload, np.uint8).reshape(z, h, w, 4)[..., [2, 1, 0, 3]].copy()
    result = []
    for chunk in np.frombuffer(payload, np.uint8).reshape(z, -1):
        if fmt == 'PF_ETC2_RGBA':
            rgba = texture2ddecoder.decode_etc2a8(chunk.tobytes(), w, h)
        elif fmt.startswith('PF_ASTC_'):
            bx, by = map(int, fmt[8:].split('x'))
            rgba = texture2ddecoder.decode_astc(chunk.tobytes(), w, h, bx, by)
        else:
            raise ValueError(fmt)
        result.append(np.array(Image.frombytes('RGBA', (w, h), rgba, 'raw', 'BGRA')))
    return np.stack(result)


def terrain_parameters():
    meta = json.loads((RAW / 'package-metadata.json').read_text())
    package = next(p for p in meta['packages'] if p['record'] == 11078)
    _, fname, resolve = read_package((RAW / package['source']).read_bytes())
    data = (RAW / package['export_source']).read_bytes()
    component = package['exports'][6]
    tag = next(t for t in component['properties'] if t['name'] == 'LayerParameters')
    count = struct.unpack_from('<i', data, tag['data_offset'])[0]
    cursor = tag['data_offset'] + 53
    layers = []
    for index in range(count):
        fields, cursor = read_properties(data, cursor, tag['data_offset'] + tag['size'], fname, resolve)
        value = {t['name']: t.get('value') for t in fields}
        if value['TextureHeightScaleOffsetParameters'][-1] == 0:
            layers.append(dict(layer=index, **value))
    assert cursor == tag['data_offset'] + tag['size'] and len(layers) == 8
    return layers


def patch_descriptors():
    data = source(11122).read_bytes()
    tags = walk(data)
    tag = next(t for t in tags if t['size'] == 8168 and t['extra'] == 16)
    values = np.frombuffer(data, '<i4', count=8168 // 4, offset=tag['body'])
    assert values[:2].tolist() == [0, 340]
    entries = values[2:].reshape(340, 6)
    assert np.all(entries[:, 4:] == 0)
    # Anonymous soft-path indices sort in the same order as the source records.
    # Validate this independently against the low-quality material-ID map.
    rank = {name: i for i, name in enumerate(sorted(entries[:, 3].tolist()))}
    return [dict(x=int(v[0]), y=int(v[1]), mip=int(v[2]), soft_path_name_index=int(v[3]),
                 source_record=11124 + rank[int(v[3])] * 2) for v in entries]


def layer_bindings(array):
    data = source(11082).read_bytes()
    tag = walk(data)[0]
    values = np.frombuffer(data, '<i4', count=tag['size'] // 4, offset=tag['body'])
    assert values[0] == 8 and tag['size'] == 100
    refs = values[1:].reshape(8, 3)
    assert refs[:, 1].tolist() == list(range(1, 9)) and np.all(refs[:, 2] == 0)
    assert sorted(refs[:, 0].tolist()) == list(range(1, 9))
    scores = np.zeros((8, 8))
    for j, record in enumerate(range(11084, 11100, 2)):
        mips, info = texture(record)
        image = pixels(mips[2], info['format'])[0, ..., :3].astype(np.float64)
        for i in range(8):
            scores[i, j] = np.sqrt(np.mean((array[i, ..., :3].astype(np.float64) - image) ** 2))
    matches = scores.argmin(axis=1)
    assert np.array_equal(matches + 1, refs[:, 0])
    assert scores.min(axis=1).max() < 5 and np.sort(scores, axis=1)[:, 1].min() > 15
    return [dict(layer=i, source_record=11084 + int(matches[i]) * 2,
                 relative_png=f'textures/record-{11084 + int(matches[i]) * 2:05}-slice-00.png',
                 dynamic_array_soft_path_name_index=int(refs[i, 0]),
                 array_slice_pixel_rmse=float(scores[i, matches[i]]),
                 second_best_rmse=float(np.sort(scores[i])[1])) for i in range(8)]


def main():
    OUT.mkdir(exist_ok=True)
    (OUT / 'textures').mkdir(exist_ok=True)
    layers = terrain_parameters()
    reports = {}
    images = {}
    for record in [11074, 11100, 11120] + list(range(11084, 11100, 2)):
        mips, info = texture(record)
        decoded = pixels(next(m for m in mips if m['payload'] is not None), info['format'])
        reports[record] = info
        images[record] = decoded
        if decoded.shape[-1] == 4:
            for i, image in enumerate(decoded):
                path = OUT / 'textures' / f'record-{record:05}-slice-{i:02}.png'
                Image.fromarray(image).save(path)
        print('TEXTURE', record, info['format'], decoded.shape, flush=True)
    preview = Image.new('RGB', (4 * 256, 2 * 280), '#252525')
    draw = ImageDraw.Draw(preview)
    for i, image in enumerate(images[11100]):
        preview.paste(Image.fromarray(image).convert('RGB'), ((i % 4) * 256, (i // 4) * 280))
        draw.text(((i % 4) * 256 + 8, (i // 4) * 280 + 260), f'Array layer {i}', fill='white')
    preview.save(OUT / 'ground-layer-contact-sheet.png')
    far = images[11074][0, ..., 0]
    Image.fromarray(far).save(OUT / 'source-far-material-ids.png')
    patches = patch_descriptors()
    grids = {m: np.zeros((2048 >> m, 2048 >> m, 2), np.uint8) for m in range(4)}
    patch_info = []
    for patch in patches:
        mips, info = texture(patch['source_record'])
        p = pixels(next(m for m in mips if m['payload'] is not None), info['format'])[0]
        assert p.shape == (128, 128, 2)
        x, y = patch['x'] * 128, patch['y'] * 128
        grids[patch['mip']][y:y + 128, x:x + 128] = p
        patch_info.append({**patch, **info,
                           'invalid_id_pixels': int(np.any(p >> 3 >= 8, axis=-1).sum()),
                           'second_low3_nonzero': int(np.count_nonzero(p[..., 1] & 7))})
    for m, grid in grids.items():
        np.savez_compressed(OUT / f'source-packed-weightmap-mip-{m}.npz', packed=grid)
    valid_mips = []
    for m, grid in grids.items():
        size = (2018 + (1 << m) - 1) >> m
        valid = grid[:size, :size]
        invalid = int(np.any(valid >> 3 >= 8, axis=-1).sum())
        assert invalid == 0 and np.all((valid[..., 1] & 7) == 0)
        valid_mips.append(dict(mip=m, valid_size=size, invalid_ids=invalid,
                               discarded_padding_texels=grid.shape[0] ** 2 - size ** 2))
    reference = grids[1][:1009, :1009, 1]
    agreement = float(np.mean(reference == far))
    assert agreement > .998
    bindings = layer_bindings(images[11100])
    report = dict(scope='Plaintext textures and numerical terrain parameters; no decryption',
                  layers=layers, textures=reports, patch_sources=patch_info,
                  layer_bindings=bindings, valid_mip_checks=valid_mips,
                  far_primary_id_agreement=agreement,
                  asset_path_names_decrypted=False,
                  association_evidence='Numeric soft paths, source ordering, 8 array-slice RGB comparisons, and independent far-ID map',
                  geometry_modified=False, scene_materials_modified=False)
    (OUT / 'ground-source-inspection.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print('PATCHES', collections.Counter(p['mip'] for p in patches),
          'valid_region_invalid_ids', [m['invalid_ids'] for m in valid_mips],
          'far_map_agreement', agreement, flush=True)


if __name__ == '__main__':
    main()
