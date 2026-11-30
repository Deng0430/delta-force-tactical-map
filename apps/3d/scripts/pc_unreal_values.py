"""Bounded value decoding for already verified plaintext UE tagged properties."""
import struct

from list_plain_pak_assets import Cursor
from read_plain_unreal_packages import read_properties


class Values:
    def __init__(self, data, fname, resolve):
        self.data, self.fname, self.resolve = data, fname, resolve

    def tagged(self, start, end, depth=0):
        if depth > 12:
            raise ValueError('Nested property budget exceeded')
        props, stop = read_properties(self.data, start, end, self.fname, self.resolve)
        return {p['name']: self.value(p, depth + 1) for p in props}, stop

    def atom(self, kind, cursor, end, subtype=None, depth=0):
        if kind in ('NameProperty', 'EnumProperty'):
            return self.fname(cursor)
        if kind in ('ObjectProperty', 'InterfaceProperty'):
            return self.resolve(cursor.number('i'))
        if kind == 'SoftObjectProperty':
            asset, sub = self.fname(cursor), cursor.string()
            return asset + (':' + sub if sub else '')
        if kind in ('StrProperty', 'StringProperty'):
            return cursor.string()
        if kind in ('IntProperty', 'UInt32Property'):
            return cursor.number('i' if kind == 'IntProperty' else 'I')
        if kind in ('Int64Property', 'UInt64Property'):
            return cursor.number('q' if kind == 'Int64Property' else 'Q')
        if kind in ('FloatProperty', 'DoubleProperty'):
            return cursor.number('f' if kind == 'FloatProperty' else 'd')
        if kind == 'ByteProperty':
            return cursor.number('B')
        if kind == 'BoolProperty':
            return bool(cursor.number('B'))
        if kind == 'StructProperty':
            sizes = {'Vector': 3, 'EncVector': 3, 'Rotator': 3, 'Vector2D': 2, 'Vector4': 4, 'Quat': 4}
            if subtype in sizes:
                return [cursor.number('f') for _ in range(sizes[subtype])]
            if subtype == 'SoftObjectPath':
                return self.atom('SoftObjectProperty', cursor, end)
            result, cursor.pos = self.tagged(cursor.pos, end, depth + 1)
            return result
        raise ValueError('Unsupported value type: ' + str((kind, subtype)))

    def value(self, prop, depth=0):
        if 'value' in prop:
            return prop['value']
        at, size, kind = prop['data_offset'], prop['size'], prop['type']
        end = at + size
        cursor = Cursor(self.data, at)
        try:
            if kind == 'TextProperty':
                flags, history = cursor.number('I'), cursor.number('b')
                if history == 0:
                    result = {'namespace': cursor.string(), 'key': cursor.string(), 'text': cursor.string()}
                elif history == -1:
                    result = {'text': cursor.string() if cursor.number('i') else ''}
                else:
                    raise ValueError('Unsupported text history')
            elif kind == 'ArrayProperty':
                count = cursor.number('i')
                if not 0 <= count <= 100000:
                    raise ValueError('Unbounded array')
                subtype = None
                inner = prop['inner_type']
                if inner == 'StructProperty':
                    self.fname(cursor)
                    if self.fname(cursor) != 'StructProperty':
                        raise ValueError('Missing array struct descriptor')
                    inner_size, array_index = cursor.number('i'), cursor.number('i')
                    subtype = self.fname(cursor)
                    cursor.read(16)
                    guid = cursor.number('B')
                    if guid:
                        cursor.read(16)
                    if array_index != 0 or cursor.pos + inner_size != end:
                        raise ValueError('Invalid array struct bounds')
                result = [self.atom(inner, cursor, end, subtype, depth) for _ in range(count)]
            elif kind == 'ByteProperty' and size == 8:
                result = self.fname(cursor)
            else:
                result = self.atom(kind, cursor, end, prop.get('struct'), depth)
            if cursor.pos != end:
                raise ValueError(f'Value did not consume exact bounds: {cursor.pos}/{end}')
            return result
        except (ValueError, IndexError, struct.error, UnicodeError) as error:
            return {'unparsed': str(error), 'offset': at, 'bytes': size, 'type': kind,
                    'struct': prop.get('struct')}
