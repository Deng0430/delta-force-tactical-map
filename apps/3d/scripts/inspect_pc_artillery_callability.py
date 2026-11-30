"""Read-only extraction of artillery entry candidates; never execute the game or blobs."""
import hashlib
import json
from pathlib import Path
import struct

from inspect_pc_levelution_native import EXE, PeReader


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "resources/pc-1.101.37119.18/artillery-audit/isolated-native-entries"
EXPECTED_SHA256 = "b00a4d11aaf8b11b72ffca8d91b65a586b89e020e99c414a083c1f0ef33b750b"


def main():
    OUT.mkdir(exist_ok=True)
    pe = PeReader(EXE)
    digest = hashlib.sha256(pe.data).hexdigest()
    if digest != EXPECTED_SHA256:
        raise ValueError("Executable differs from the previously recorded source; refusing stale offsets")

    def string_at(address):
        offset = pe.offset(address - pe.image_base)
        data = pe.data[offset:offset + 180]
        end = data.find(b"\0")
        if end < 0:
            raise ValueError("Type string has no terminator within bound")
        text = data[:end].decode("ascii")
        if not all(32 <= ord(c) < 127 for c in text):
            raise ValueError("Non-ASCII registration string")
        return text

    records = []
    for name in ["TryFindPoint", "SpawnShell", "Tick", "TraceSingle"]:
        needle = b"\0" + name.encode("ascii") + b"\0"
        position = 0
        while True:
            found = pe.data.find(needle, position)
            if found < 0:
                break
            name_offset = found + 1
            position = name_offset + len(name)
            name_va = pe.image_base + pe.rva(name_offset)
            pointer = struct.pack("<Q", name_va)
            cursor = 0
            while True:
                reference = pe.data.find(pointer, cursor)
                if reference < 0:
                    break
                cursor = reference + 8
                try:
                    words = struct.unpack_from("<6Q", pe.data, reference)
                    if not 1 <= words[5] <= 24:
                        continue
                    array = pe.offset(words[4] - pe.image_base)
                    types = struct.unpack_from("<" + "Q" * words[5], pe.data, array)
                    names = [string_at(x) for x in types]
                    if names[0] != "AArtilleryShellingTemplate *":
                        continue
                    result_type = string_at(words[3])
                    targets = [(x, pe.offset(x - pe.image_base)) for x in words[1:3]]
                except (ValueError, UnicodeDecodeError, struct.error):
                    continue
                item = {
                    "method_name": name,
                    "registration_file_offset": hex(reference),
                    "name_string_file_offset": hex(name_offset),
                    "registered_return_type": result_type,
                    "registered_parameter_type_entries": names,
                    "complete_abi_and_object_layout_verified": False,
                    "entry_candidates": [],
                }
                for index, (va, offset) in enumerate(targets, 1):
                    rva = va - pe.image_base
                    bounds = pe.function(rva)
                    bounded = bounds is not None and bounds[0] == rva
                    length = bounds[1] - rva if bounded else 96
                    if not 0 < length <= 65536:
                        raise ValueError("Unexpected candidate size")
                    content = pe.data[offset:offset + length]
                    stem = f"{name}-entry{index}-{rva:08x}"
                    binary = OUT / (stem + ".bin")
                    binary.write_bytes(content)
                    instructions = list(pe.disassembler.disasm(content, va))
                    assembly = OUT / (stem + ".asm")
                    lines = [
                        "; Diagnostic decoding of unverified/protected entry bytes, not recovered game logic.",
                        "; Do not load or execute this blob as an independent native function.",
                        f"; Source {EXE}; VA {va:#x}; file offset {offset:#x}",
                        "; Range: " + ("PE unwind entry range" if bounded else "96-byte entry sample; function extent unknown"),
                    ]
                    lines.extend(f"{x.address:016x}  {x.bytes.hex():24} {x.mnemonic:10} {x.op_str}"
                                 for x in instructions)
                    assembly.write_text("\n".join(lines) + "\n", "utf-8")
                    first = instructions[0] if instructions else None
                    item["entry_candidates"].append({
                        "virtual_address": hex(va), "file_offset": hex(offset),
                        "range_basis": "PE unwind metadata" if bounded else "entry sample only",
                        "function_extent_known": bounded,
                        "byte_count": len(content),
                        "sha256": hashlib.sha256(content).hexdigest(),
                        "binary": str(binary), "diagnostic_assembly": str(assembly),
                        "first_instruction": None if first is None else first.mnemonic + " " + first.op_str,
                        "decoded_prefix_bytes": sum(x.size for x in instructions),
                        "native_logic_verified": False,
                        "input_output_test_executed": False,
                    })
                records.append(item)

    if not {"TryFindPoint", "SpawnShell", "Tick"}.issubset({x["method_name"] for x in records}):
        raise ValueError("Expected artillery registration entries were not found")
    report = {
        "date": "2026-11-12", "source_executable": str(EXE), "sha256": digest,
        "matches_previously_recorded_executable": True,
        "game_process_started_by_this_script": False,
        "game_installation_modified_by_this_script": False,
        "native_machine_code_executed_by_this_script": False,
        "input_output_test_executed": False,
        "registration_entries": records,
        "conclusion": "Entry candidates were copied and inspected. Their protected/unverified bytes do not establish runnable implementations. No independent callable artillery function or genuine landing-point output was obtained.",
        "remaining_requirements": [
            "Recover runnable native instructions or obtain a matching initialized runtime snapshot.",
            "Establish which registration pointer is a wrapper and locate the actual implementation.",
            "Recover the required AArtilleryShellingTemplate object layout, initialization and complete calling convention.",
            "Identify and supply genuine dependencies such as world queries, random state, object creation and timing; their exact use is not yet recovered.",
        ],
    }
    path = OUT / "callability-inspection.json"
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", "utf-8")
    print(json.dumps({"report": str(path), "methods": [x["method_name"] for x in records],
                      "entry_blobs": sum(len(x["entry_candidates"]) for x in records),
                      "executable_hash_unchanged": True, "input_output_test_executed": False}, ensure_ascii=False))


if __name__ == "__main__":
    main()
