"""Bounded-memory iteration over one top-level JSON array in retained audit data."""
import json
from pathlib import Path
import re

def records(path,key,chunk_size=2**20,maximum_record_bytes=128*2**20):
    path=Path(path)
    decoder=json.JSONDecoder()
    marker=re.compile(r'"'+re.escape(key)+r'"\s*:\s*\[')
    with path.open('r',encoding='utf-8')as handle:
        buffer='';position=0;found=False
        while not found:
            block=handle.read(chunk_size)
            if not block:raise ValueError('JSON array not found: '+key)
            buffer+=block
            match=marker.search(buffer)
            if match:position=match.end();found=True
            elif len(buffer)>4*chunk_size:raise ValueError('Expected top-level array was not near the document header')
        while True:
            while position<len(buffer)and(buffer[position].isspace()or buffer[position]==','):position+=1
            if position<len(buffer)and buffer[position]==']':return
            try:
                value,end=decoder.raw_decode(buffer,position)
            except json.JSONDecodeError:
                if position:
                    buffer=buffer[position:];position=0
                if len(buffer)>maximum_record_bytes:raise ValueError('One retained JSON record exceeded bounded memory budget')
                block=handle.read(chunk_size)
                if not block:raise
                buffer+=block
                continue
            position=end
            yield value
            if position>chunk_size:
                buffer=buffer[position:];position=0

