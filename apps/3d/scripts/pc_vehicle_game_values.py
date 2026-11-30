"""Decode native RichCurve keys in offline PC client game data."""
import math
import struct

from recover_pc_commander_config import PcTableDecoder,analyze_pc_commander,recovery
from pc_unreal_values import Values
from list_plain_pak_assets import Cursor


def rich_curve_key(cursor):
    modes=[cursor.number('B') for _ in range(3)]
    values=[cursor.number('f') for _ in range(6)]
    if any(value>6 for value in modes) or not all(math.isfinite(value) for value in values):
        raise ValueError('Invalid native rich-curve key')
    return dict(zip(('interp_mode','tangent_mode','tangent_weight_mode','time','value','arrive_tangent','arrive_tangent_weight','leave_tangent','leave_tangent_weight'),modes+values))


class GameTableDecoder(PcTableDecoder):
    SMALL_INTS={'Int8Property':('b',1),'UInt8Property':('B',1),'Int16Property':('h',2),'UInt16Property':('H',2)}

    def atom(self,cursor,kind,end,depth=0):
        if kind in self.SMALL_INTS:return cursor.number(self.SMALL_INTS[kind][0])
        return super().atom(cursor,kind,end,depth)

    def value(self,tag,depth=0):
        if tag['type'] in self.SMALL_INTS:
            fmt,size=self.SMALL_INTS[tag['type']]
            if tag['size']!=size:raise ValueError('Small integer bounds disagree')
            return Cursor(self.data,tag['data_offset']).number(fmt)
        if tag['type']=='ArrayProperty' and tag['inner_type']=='StructProperty' and tag['size']>4:
            cursor=Cursor(self.data,tag['data_offset']);end=cursor.pos+tag['size'];count=cursor.number('i')
            self.fname(cursor);inner=self.fname(cursor);size,index=cursor.number('i'),cursor.number('i')
            native=self.fname(cursor);cursor.read(16);guid=cursor.number('B')
            if native=='RichCurveKey':
                if not 0<=count<=100000 or inner!='StructProperty' or index or guid or cursor.pos+size!=end or size!=count*27:
                    raise ValueError('RichCurveKey native bounds disagree')
                return [rich_curve_key(cursor) for _ in range(count)]
        return super().value(tag,depth)


class GameValues(Values):
    def value(self,prop,depth=0):
        if prop['type']=='MapProperty' and (prop['key_type'],prop['value_type'])==('EnumProperty','ObjectProperty'):
            cursor=Cursor(self.data,prop['data_offset']);end=cursor.pos+prop['size']
            removed=cursor.number('i')
            if removed!=0:raise ValueError('Removed map keys are not supported in this bounded reader')
            count=cursor.number('i')
            if not 0<=count<=10000:raise ValueError('Invalid map count')
            result=[{'key':self.atom(prop['key_type'],cursor,end,depth=depth+1),
                     'value':self.atom(prop['value_type'],cursor,end,depth=depth+1)} for _ in range(count)]
            if cursor.pos!=end:raise ValueError('Map did not consume exact bounds')
            return result
        return super().value(prop,depth)

    def atom(self,kind,cursor,end,subtype=None,depth=0):
        if kind=='StructProperty' and subtype=='RichCurveKey':return rich_curve_key(cursor)
        if kind=='StructProperty' and subtype=='SimpleCurveKey':
            return {'time':cursor.number('f'),'value':cursor.number('f')}
        return super().atom(kind,cursor,end,subtype,depth)
