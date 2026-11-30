"""Read independently tagged PC buff fields, preserving unsupported properties explicitly."""
import contextlib
import hashlib
import io
import json
from pathlib import Path

from recover_pc_commander_config import PcTableDecoder, analyze_pc_commander
from read_plain_unreal_packages import read_properties
from list_plain_pak_assets import Cursor

ROOT = Path(__file__).resolve().parents[1] / "resources/pc-1.101.37119.18"
NAMED = ROOT / "named-commander-resources"
OUT = ROOT / "field-support-audit/decoded-tables"


def main():
    manifest = json.loads((NAMED / "extraction-manifest.json").read_text("utf-8"))
    names = {"BasicBuff", "BasicBuff_CombinationTable", "Buff", "Buff_CombinationTable"}
    for entry in manifest.values():
        source = NAMED / entry["file"]
        if source.stem not in names or source.suffix != ".uasset" or "/RedirectDataTables/" in entry["path"]:
            continue
        header = source.read_bytes()
        data = source.with_suffix(".uexp").read_bytes()
        package, fname, resolve = analyze_pc_commander.package_reader(header)
        export = next(x for x in package["exports"] if x["class"] == "/Script/Engine.DataTable")
        start = export["serial_offset"] - len(header)
        end = start + export["serial_size"]
        properties, offset = read_properties(data, start, end, fname, resolve)
        cursor = Cursor(data, offset)
        assert cursor.number("i") == 0
        count = cursor.number("i")
        assert 0 <= count <= 100000
        decoder = PcTableDecoder(package, data, fname, resolve)
        rows, skipped = [], []
        for _ in range(count):
            name = fname(cursor)
            tags, cursor.pos = read_properties(data, cursor.pos, end, fname, resolve)
            fields = {}
            for tag in tags:
                try:
                    with contextlib.redirect_stdout(io.StringIO()):
                        fields[tag["name"]] = decoder.value(tag, 0)
                except Exception as error:
                    payload = data[tag["data_offset"]:tag["data_offset"] + tag["size"]]
                    skipped.append({"row_name": name, "property": tag["name"], "tag": tag,
                                    "error": str(error), "sha256": hashlib.sha256(payload).hexdigest()})
            rows.append({"row_name": name, **fields})
        assert cursor.pos == end
        result = {"source": entry, "header_sha256": hashlib.sha256(header).hexdigest(),
                  "payload_sha256": hashlib.sha256(data).hexdigest(), "row_count": count,
                  "tag_boundaries_and_table_end_verified": True,
                  "all_values_decoded": not skipped, "skipped_properties": skipped, "rows": rows}
        (OUT / (source.stem + ".json")).write_text(json.dumps(result, ensure_ascii=False, indent=2), "utf-8")
        print(json.dumps({"table": source.stem, "rows": count, "skipped_properties": len(skipped),
                          "boundaries_verified": True}, ensure_ascii=False))


if __name__ == "__main__":
    main()
