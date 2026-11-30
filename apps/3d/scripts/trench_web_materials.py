"""Bounded source-material atlas for the web preview; never modifies sources."""
import collections
import struct
import numpy as np
from PIL import Image


def source_sections(data, selected, definition, original):
    """Validate complete face ranges against this exact native LOD's indices."""
    count = selected['triangle_count']
    slots = definition['material_slots']
    indices = np.frombuffer(data, '<u4' if selected['index_stride'] == 4 else '<u2', count * 3, selected['index_offset'])
    if len(slots) == 1:
        return [dict(slot=0, first_triangle=0, triangles=count)]
    if selected['file'].endswith('.uexp'):
        tail = selected['buffer_offset'] - 14
        for stride in (36, 28, 32, 40):
            for number in range(1, min(64, len(slots)) + 1):
                start = tail - number * stride - 4
                if start < 0 or struct.unpack_from('<i', data, start)[0] != number:
                    continue
                result, first = [], 0
                for i in range(number):
                    material, offset, triangles, lo, hi = struct.unpack_from('<5i', data, start + 4 + i * stride)
                    if not (0 <= material < len(slots) and offset == first and triangles > 0 and offset + triangles * 3 <= len(indices)):
                        break
                    part = indices[offset:offset + triangles * 3]
                    if part.min() != lo or part.max() != hi:
                        break
                    result.append(dict(slot=material, first_triangle=offset // 3, triangles=triangles))
                    first += triangles * 3
                if len(result) == number and first == len(indices):
                    return result
    if not selected['file'].endswith('.uexp') and original:
        # Streamed LOD render buffers live in .ubulk while their face->slot
        # tables remain in the original .uexp. Validate every section against
        # this selected buffer, accepting only one unambiguous assignment.
        metadata = definition.get('_metadata')
        candidates = {}
        if metadata is not None:
            for stride in (36, 28, 32, 40):
                for start in range(definition['native_offset'], min(definition['export_end'], len(metadata)) - 4):
                    number = struct.unpack_from('<i', metadata, start)[0]
                    if not 1 <= number <= min(64, len(slots)) or start + 4 + number * stride + 12 > len(metadata):
                        continue
                    result, first = [], 0
                    for i in range(number):
                        raw = struct.unpack_from('<' + 'i' * (stride // 4), metadata, start + 4 + i * stride)
                        material, offset, triangles, lo, hi = raw[:5]
                        if not (0 <= material < len(slots) and offset == first and triangles > 0 and offset + triangles * 3 <= len(indices) and all(v in (0, 1) for v in raw[5:])):
                            break
                        part = indices[offset:offset + triangles * 3]
                        if part.min() != lo or part.max() != hi:
                            break
                        result.append(dict(slot=material, first_triangle=offset // 3, triangles=triangles))
                        first += triangles * 3
                    if len(result) == number and first == len(indices):
                        candidates[str(result)] = result
            if len(candidates) == 1:
                return next(iter(candidates.values()))
    # The verified original assignment is usable only for its exact face count.
    if original and sum(s['triangles'] for s in original['sections']) == count:
        return original['sections']
    return []


class MaterialAtlas:
    def __init__(self, root, output, load, categories):
        self.root, self.output = root, output
        folder = root / 'material-data'
        self.definitions = load(folder / 'mesh-material-slots.json')['meshes']
        self.sections = load(folder / 'mesh-sections.json')['meshes']
        self.recipes = load(folder / 'portable-materials.json')['materials']
        self.categories = categories
        self.category_ids = {m['id']: i for i, m in enumerate(categories)}
        self.usage = collections.Counter()
        self.tiles = {}
        self.verified = self.fallback = 0
        self.lod_material_fallbacks = 0
        self.recipe_names = collections.defaultdict(list)
        for ref in self.recipes:
            self.recipe_names[ref.rsplit('/', 1)[-1].removesuffix('_HD')].append(ref)

    def slot_reference(self, ident, slot_index):
        slot = self.definitions[ident]['material_slots'][slot_index]
        ref = slot['MaterialInterface'].split('.')[0]
        if ref in self.recipes:
            return ref
        # Low native LODs often point at legacy non-HD material slots which
        # were not recovered. Reuse this slot's declared imported material
        # name when it identifies exactly one recovered HD recipe.
        name = slot.get('ImportedMaterialSlotName', slot.get('MaterialSlotName', '')).removesuffix('_HD')
        matches = self.recipe_names.get(name, [])
        if len(matches) == 1:
            self.lod_material_fallbacks += 1
            return matches[0]
        return ref

    def prepare(self, groups, library, *, grid=8, inner=192, resolve_aliases=False):
        for ident, items in groups.items():
            for slot_index, slot in enumerate(self.definitions[ident]['material_slots']):
                ref = self.slot_reference(ident, slot_index) if resolve_aliases else slot['MaterialInterface'].split('.')[0]
                recipe = self.recipes.get(ref)
                if recipe and recipe.get('color_png') and recipe['blend_mode'] == 'BLEND_Opaque':
                    # Architecture gets priority over numerous small debris types.
                    priority = 4 if any(k in library[ident]['asset'].lower() for k in ('building', 'trenches', 'sandbag', 'wall', 'roof')) else 1
                    self.usage[ref] += len(items) * priority
        self.tiles = {ref: i + 8 for i, (ref, _) in enumerate(self.usage.most_common(grid * grid - 8))}
        gutter, cell = 8, inner + 16
        albedo = Image.new('RGB', (cell * grid, cell * grid), '#888878')
        normal = Image.new('RGB', (cell * grid, cell * grid), (128, 128, 255))
        for ref, tile in self.tiles.items():
            recipe = self.recipes[ref]
            for field, atlas, is_normal in [('color_png', albedo, False), ('normal_png', normal, True)]:
                if not recipe.get(field):
                    continue
                image = Image.open(self.root / 'material-data' / recipe[field]).convert('RGB').resize((inner, inner), Image.Resampling.LANCZOS)
                array = np.asarray(image)
                if is_normal:
                    n = array.astype(np.float32) / 127.5 - 1
                    n /= np.maximum(np.linalg.norm(n, axis=2, keepdims=True), .01)
                    array = np.clip(np.rint(n * 127.5 + 127.5), 0, 255).astype('u1')
                # Wrapped gutters prevent linear/mipmap samples borrowing neighbors.
                padded = Image.fromarray(np.pad(array, ((gutter, gutter), (gutter, gutter), (0, 0)), mode='wrap'))
                atlas.paste(padded, ((tile % grid) * cell, (tile // grid) * cell))
        # Generic fallback surfaces reuse the same atlas and add no draw calls.
        representatives = ['MI_M_RetroWar_Rock_Fragments_01_HD', 'MI_M_EM32_Concrete_Retrowar_01_HD',
                           'MI_H_GEN_SandBags_02b_HD', 'MI_M_Props_Agricultural_Plankwall_07_HD',
                           'MI_H_FutureTech_Continuous_Metal_04_A_HD', None,
                           'MI_M_Props_Agricultural_Fabric_02c_HD', 'MI_M_Building_Agricultural_VillageRoof_03_HD']
        for tile, material in enumerate(self.categories):
            recipe = next((r for ref, r in self.recipes.items() if ref.rsplit('/', 1)[-1] == representatives[tile]), None)
            if tile == 5:
                image = Image.open(self.root / 'material-data/ground/layer-00.png').convert('RGB').resize((inner, inner), Image.Resampling.LANCZOS)
            elif recipe:
                image = Image.open(self.root / 'material-data' / recipe['color_png']).convert('RGB').resize((inner, inner), Image.Resampling.LANCZOS)
            else:
                image = Image.new('RGB', (inner, inner), material['color'])
            array = np.asarray(image).astype(np.float32)
            base = np.array(Image.new('RGB', (1, 1), material['color']).getpixel((0, 0)))
            array = np.clip((array - array.mean(axis=(0, 1))) * .6 + base, 0, 255).astype('u1')
            destination = ((tile % grid) * cell, (tile // grid) * cell)
            albedo.paste(Image.fromarray(np.pad(array, ((gutter, gutter), (gutter, gutter), (0, 0)), mode='wrap')), destination)
            if tile == 5:
                # Small generic ground grain, explicitly a preview normal,
                # derived once offline rather than procedural noise per pixel.
                luminance = array.astype(np.float32).mean(axis=2) / 255
                gx = np.roll(luminance, -1, axis=1) - np.roll(luminance, 1, axis=1)
                gy = np.roll(luminance, -1, axis=0) - np.roll(luminance, 1, axis=0)
                n = np.stack((-gx * 2, -gy * 2, np.ones_like(gx)), axis=2)
                n /= np.linalg.norm(n, axis=2, keepdims=True)
                n = np.clip(np.rint(n * 127.5 + 127.5), 0, 255).astype('u1')
                normal.paste(Image.fromarray(np.pad(n, ((gutter, gutter), (gutter, gutter), (0, 0)), mode='wrap')), destination)
        averages = []
        for tile in range(grid * grid):
            image = albedo.crop(((tile % grid)*cell+gutter, (tile // grid)*cell+gutter, (tile % grid)*cell+gutter+inner, (tile // grid)*cell+gutter+inner))
            averages.extend(np.rint(np.asarray(image).mean(axis=(0, 1))).astype('u1').tolist())
        albedo.save(self.output / 'material-color.webp', quality=84, method=6)
        normal.save(self.output / 'material-normal.webp', quality=80, method=6)
        return dict(colorUrl='material-color.webp', normalUrl='material-normal.webp', grid=grid, inner=inner,
                    gutter=gutter, cell=cell, size=cell * grid, sourceMaterials=len(self.tiles), averageColors=averages,
                    scope='Verified source slot + UV0; opaque albedo and tangent normals. Other shaders use category fallback.')

    def attributes(self, mesh, selected, data, used, category):
        count = selected['vertex_count']
        pos = selected['vertex_offset'] + count * 12
        channels, _, full_uv, _, _ = struct.unpack_from('<5i', data, pos + 2)
        tangent_size = struct.unpack_from('<i', data, pos + 22)[0]
        uv_header = pos + 30 + tangent_size * count
        uv = np.frombuffer(data, '<f4' if full_uv else '<f2', count * channels * 2, uv_header + 8).reshape(count, channels, 2)[:, 0].astype('<f4')
        tiles = np.full(count, self.category_ids[category], 'u1')
        definition = self.definitions[mesh['id']]
        if not selected['file'].endswith('.uexp') and '_metadata' not in definition:
            definition['_metadata'] = (self.root / mesh['header']).with_suffix('.uexp').read_bytes()
        sections = source_sections(data, selected, definition, self.sections.get(mesh['id']))
        faces = np.frombuffer(data, '<u4' if selected['index_stride'] == 4 else '<u2', selected['triangle_count'] * 3, selected['index_offset']).reshape(-1, 3)
        assigned = np.full(count, -1, 'i2')
        for section in sections:
            ref = self.slot_reference(mesh['id'], section['slot'])
            tile = self.tiles.get(ref, self.category_ids[category])
            vertices = np.unique(faces[section['first_triangle']:section['first_triangle'] + section['triangles']])
            # Source sections normally split material-boundary vertices. If they
            # do not, fall back rather than interpolate unrelated atlas cells.
            if np.any((assigned[vertices] >= 0) & (assigned[vertices] != tile)):
                return np.zeros((len(used), 2), '<f4'), np.full(len(used), self.category_ids[category], 'u1')
            new_vertices = vertices[assigned[vertices] < 0]
            assigned[vertices] = tile
            tiles[vertices] = tile
            if tile >= 8:
                scale = self.recipes[ref]['uv_scale_offset']
                uv[new_vertices] = uv[new_vertices] * scale[:2] + scale[2:]
        if not np.isfinite(uv).all():
            raise ValueError('Invalid UV data: ' + mesh['asset'])
        self.verified += bool(sections)
        self.fallback += not bool(sections)
        uv[tiles < 8] = 0
        return uv[used], tiles[used]
