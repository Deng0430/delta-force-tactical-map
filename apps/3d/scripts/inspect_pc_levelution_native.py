"""Inspect PC levelution metadata and emit unvalidated disassembly diagnostics."""
import argparse
import bisect
import hashlib
import json
import mmap
from pathlib import Path
import re
import struct

import capstone
import numpy as np

EXE = Path('D:/Delta Force/Delta Force/DeltaForce/Binaries/Win64/DeltaForceClient-Win64-Shipping.exe')
OUTPUT = Path(__file__).resolve().parents[1] / 'resources/pc-1.101.37119.18/ember-commander-audit/native-levelution'


class PeReader:
    def __init__(self, path):
        self.handle = path.open('rb')
        self.data = mmap.mmap(self.handle.fileno(), 0, access=mmap.ACCESS_READ)
        pe = struct.unpack_from('<I', self.data, 0x3c)[0]
        assert self.data[pe:pe + 4] == b'PE\0\0'
        count = struct.unpack_from('<H', self.data, pe + 6)[0]
        optional_size = struct.unpack_from('<H', self.data, pe + 20)[0]
        optional = pe + 24
        assert struct.unpack_from('<H', self.data, optional)[0] == 0x20b
        self.image_base = struct.unpack_from('<Q', self.data, optional + 24)[0]
        self.sections = []
        for index in range(count):
            at = optional + optional_size + 40 * index
            virtual_size, rva, raw_size, raw = struct.unpack_from('<4I', self.data, at + 8)
            flags = struct.unpack_from('<I', self.data, at + 36)[0]
            self.sections.append({'rva': rva, 'raw': raw, 'raw_size': raw_size,
                                  'virtual_size': virtual_size, 'flags': flags})
        rva, length = struct.unpack_from('<II', self.data, optional + 112 + 3 * 8)
        raw = self.offset(rva)
        self.functions = np.frombuffer(self.data[raw:raw + length], dtype='<u4').reshape(-1, 3)
        self.starts = self.functions[:, 0]
        assert np.all(self.starts[1:] >= self.starts[:-1])
        self.disassembler = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
        self.disassembler.detail = True

    def offset(self, rva):
        for section in self.sections:
            if section['rva'] <= rva < section['rva'] + section['raw_size']:
                return rva - section['rva'] + section['raw']
        raise ValueError('RVA outside raw sections: ' + hex(rva))

    def rva(self, offset):
        for section in self.sections:
            if section['raw'] <= offset < section['raw'] + section['raw_size']:
                return offset - section['raw'] + section['rva']
        raise ValueError('Offset outside sections: ' + hex(offset))

    def function(self, rva):
        index = bisect.bisect_right(self.starts, rva) - 1
        if index < 0:
            return None
        begin, end, unwind = map(int, self.functions[index])
        return (begin, end, unwind) if begin <= rva < end else None

    def instructions(self, begin, end):
        offset = self.offset(begin)
        return list(self.disassembler.disasm(self.data[offset:offset + end - begin], self.image_base + begin))


def scan_labels(pe):
    pattern = rb'(?:ADamageEventTriggerVolume|ABattleSectorAnchor|AGameState_Breakthrough|UBreakthroughSectorPoint|UBattleFieldCommanderSkillComponent)::[A-Za-z0-9_]+'
    labels = {pe.image_base + pe.rva(m.start()): m.group().decode()
              for m in re.finditer(pattern, pe.data)}
    matches = []
    lea = re.compile(rb'[\x48\x4c]\x8d[\x05\x0d\x15\x1d\x25\x2d\x35\x3d]....', re.DOTALL)
    for section in pe.sections:
        if not section['flags'] & 0x20000000:
            continue
        offset_to_va = pe.image_base + section['rva'] - section['raw']
        for match in lea.finditer(pe.data, section['raw'], section['raw'] + section['raw_size']):
            va = match.start() + offset_to_va
            target = va + 7 + struct.unpack_from('<i', pe.data, match.start() + 3)[0]
            if target not in labels:
                continue
            function = pe.function(va - pe.image_base)
            if function:
                matches.append({'label': labels[target], 'label_va': hex(target),
                                'reference_va': hex(va), 'function_rva': function[0],
                                'function_end_rva': function[1], 'unwind_rva': function[2]})
    return matches


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--filter', default=r'DamageEventTriggerVolume|BattleSectorAnchor::(?:.*BigEvent.*|CanReborn|HandleOnSetOwnerCamp)')
    parser.add_argument('--rva', action='append', default=[])
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    pe = PeReader(EXE)
    index = OUTPUT / 'profile-function-index.json'
    if index.exists():
        saved = json.loads(index.read_text('utf-8'))
        assert saved['exe_bytes'] == EXE.stat().st_size and saved['exe_mtime_ns'] == EXE.stat().st_mtime_ns
        labels = saved['labels']
    else:
        labels = scan_labels(pe)
        saved = {'exe': str(EXE), 'exe_bytes': EXE.stat().st_size,
                 'exe_mtime_ns': EXE.stat().st_mtime_ns,
                 'exe_sha256': hashlib.sha256(pe.data).hexdigest(),
                 'image_base': hex(pe.image_base), 'labels': labels}
        index.write_text(json.dumps(saved, indent=2), 'utf-8')
    names = {}
    for label in labels:
        name = re.sub(r'_(?:BSAS|BS|ES)$', '', label['label'])
        names.setdefault(label['function_rva'], set()).add(name)
    selected = {label['function_rva']: label['function_end_rva'] for label in labels
                if re.search(args.filter, label['label'])}
    for value in args.rva:
        function = pe.function(int(value, 0))
        assert function
        selected[function[0]] = function[1]
    report = []
    for begin, end in sorted(selected.items()):
        instructions = pe.instructions(begin, end)
        display_name = '_'.join(sorted(names.get(begin, {f'function_{begin:x}'})))
        file = f'{begin:08x}-' + display_name.replace('::', '__') + '.asm'
        lines = ['; Diagnostic disassembly. Function-body validity has not been established.',
                 f'; {display_name}', f'; Source {EXE}', f'; RVA {begin:#x}..{end:#x}']
        calls = []
        for insn in instructions:
            annotation = ''
            if insn.mnemonic in ('call', 'jmp') and insn.operands and insn.operands[0].type == capstone.x86.X86_OP_IMM:
                target = insn.operands[0].imm - pe.image_base
                annotation = ' | ' + ', '.join(sorted(names.get(target, set()))) if target in names else ''
                calls.append({'rva': insn.address - pe.image_base, 'target_rva': target,
                              'names': sorted(names.get(target, set()))})
            lines.append(f'{insn.address:016x}  {insn.bytes.hex():24} {insn.mnemonic:8} {insn.op_str}{annotation}')
        (OUTPUT / file).write_text('\n'.join(lines) + '\n', 'utf-8')
        report.append({'function_rva': begin, 'function_end_rva': end, 'names': sorted(names.get(begin, set())),
                       'native_function_logic_verified': False,
                       'file': file, 'instructions': len(instructions), 'direct_calls': calls,
                       'byte_range_sha256': hashlib.sha256(pe.data[pe.offset(begin):pe.offset(begin) + end - begin]).hexdigest()})
    (OUTPUT / 'last-disassembly-report.json').write_text(json.dumps(report, indent=2), 'utf-8')
    print(json.dumps({'profile_label_references': len(labels), 'identified_functions': len(names),
                      'disassembled_functions': len(report), 'output': str(OUTPUT)}))
    for entry in report:
        print(hex(entry['function_rva']), entry['instructions'], ', '.join(entry['names']))


if __name__ == '__main__':
    main()
