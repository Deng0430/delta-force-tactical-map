"""Collect PC support configuration with explicit mode and parser limitations."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "resources/pc-1.101.37119.18"
NAMED = ROOT / "named-commander-resources"
OUT = ROOT / "field-support-audit"


def read(path):
    return json.loads(path.read_text("utf-8"))


def main():
    manifest = read(NAMED / "extraction-manifest.json")
    old = read(NAMED / "decoded-tables.json")
    sources = {}

    def verify(entry, decoded=None):
        path = NAMED / entry["file"]
        paths = [path, path.with_suffix(".uexp")] if path.suffix == ".uasset" else [path]
        for path in paths:
            item = next(x for x in manifest.values() if NAMED / x["file"] == path)
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            assert digest == item["sha256"], path
            expected = None if decoded is None else decoded.get("header_sha256" if path.suffix == ".uasset" else "payload_sha256")
            assert expected is None or digest == expected, path
            sources[str(path.resolve())] = {"file": str(path.resolve()), "sha256": digest,
                                            "pak": item["pak"], "asset": item["path"]}

    def existing(name):
        data = next(x for x in old if x["path"].endswith("/" + name + ".uasset"))
        assert data["end_verified"] and not data["unknown_fields"]
        verify(next(x for x in manifest.values() if x["path"] == data["path"]), data)
        return data

    rank = existing("RankSkillConfig")
    vehicle = existing("VehicleDataTable")
    limits = existing("BreakthroughAirDropVehicleLimitTable")
    commander = existing("BattleFieldCommanderRankSkillTable")
    registry = existing("DataTableAssetInfo")
    skills = read(ROOT / "guided-missile-audit/SkillDataConfig_Common.json")
    verify(skills["source"], skills)
    ids = [1001013, 1001014, 1001015, 1001016, 1001017, 1001021, 1001025, 1001030]
    rank_rows = {str(x["SkillID"]): x for x in rank["rows"] if x["SkillID"] in ids}
    assert all("EDFMGamePlaySubMode::GamePlaySubMode_Commander" not in x["CloseGameSubModes"] for x in rank_rows.values())
    packages = {}
    for path in (OUT / "decoded-packages").glob("*.json"):
        data = read(path)
        verify(data["source"], data)
        packages[path.stem] = {
            "source": data["source"], "failures": data["failures"],
            "defaults": [x["values"] for x in data["exports"] if x["name"].startswith("Default__")],
            "superclasses": [x["super_path"] for x in data["exports"] if x.get("super_path")],
        }
    tables = {}
    for path in (OUT / "decoded-tables").glob("*.json"):
        data = read(path)
        assert data.get("end_verified") or data.get("tag_boundaries_and_table_end_verified"), path
        verify(data["source"], data)
        tables[path.stem] = data
    smoke = next(x for x in tables["SmokeDataConfig"]["rows"] if x["SmokeID"] == 17)
    assert (smoke["SmokeRadius"], smoke["SmokeHeight"], smoke["SmokeLifeTime"]) == (600, 400, 15)
    smoke_shell = packages["BP_SectorSmoke_ArtilleryShell_New"]["defaults"][0]
    assert smoke_shell["SmokeId"] == 17
    flag = packages["BP_RankSkillRebornFlag"]["defaults"][0]
    assert flag["AutoDestroyTime"] == 60 and flag["ConfigAvaliableCount"] == 9999
    attack_table = read(ROOT / "guided-missile-audit/AttackerValueTable.json")
    explode_table = read(ROOT / "guided-missile-audit/DamageExplodeValue.json")
    verify(attack_table["source"], attack_table)
    verify(explode_table["source"], explode_table)
    attacks = [x for x in attack_table["rows"] if x["AttackerValueId"] in [2000003, 2000010]]
    explosions = [x for x in explode_table["rows"] if x["ExplodeValueId"] in [x["DefaultDamageId"] for x in attacks]]
    overrides = []
    for prefix, key, targets, suffixes in [
        ("SkillDataConfig", "SkillID", ids, ["SkillDev", "CombinationTable", "CombinationTable_MPRedirect"]),
        ("AttackerValueTable", "AttackerValueId", [2000003, 2000010], ["SkillDev", "Skill", "CombinationTable"]),
        ("DamageExplodeValue", "ExplodeValueId", [10, 1001030], ["SkillDev", "Skill", "CombinationTable"]),
    ]:
        for suffix in suffixes:
            path = ROOT / "guided-missile-audit" / (prefix + "_" + suffix + ".json")
            data = read(path)
            verify(data["source"], data)
            hits = [x for x in data["rows"] if x.get(key) in targets]
            overrides.append({"table": path.stem, "matches": hits})
    localization = read(OUT / "skill-localization.json")
    verify(localization["source"])
    buff_rows = {}
    for name, data in tables.items():
        if name.startswith(("Buff", "BasicBuff")):
            rows = [x for x in data["rows"] if x["row_name"] in ["100117", "19070005"]]
            skipped = [x for x in data.get("skipped_properties", []) if x["row_name"] in ["100117", "19070005"]]
            if rows:
                buff_rows[name] = {"rows": rows, "skipped_properties": skipped}
    selected_loads = [x for x in registry["rows"] if x["row_name"] in [
        "SmokeDataConfig", "BuffTable", "BuffEffect", "Damage/AttackerValueTable", "Damage/DamageExplodeValue",
        "RankSkillConfig", "Vehicle/VehicleDatatable", "Vehicle/VehicleAirDropExtraSkillDataTable",
        "BattleField/FreeBuildFortificationDataConfigTable", "Breakthrough/BattleFieldFreeBuildRankSkillTable"]]
    result = {
        "date": "2026-11-12", "platform": "PC", "resource_version": "1.101.37119.18.19",
        "installation": "D:/Delta Force/Delta Force", "game_started_for_this_audit": False,
        "rank_skill_rows": rank_rows,
        "skill_rows": [x for x in skills["rows"] if x["SkillID"] in ids],
        "skill_localization": localization["selected_rows"], "packages": packages,
        "smoke_row_17": smoke, "related_attacker_rows": attacks, "related_explosion_rows": explosions,
        "buff_rows": buff_rows, "commander_rank_skill_rows": commander["rows"],
        "free_build_rank_rows": tables["BattleFieldFreeBuildRankSkillTable"]["rows"],
        "free_build_fortification_rows": tables["FreeBuildFortificationDataConfigTable"]["rows"],
        "airdrop_vehicle_rows": vehicle["rows"], "airdrop_limit_rows": limits["rows"],
        "vehicle_airdrop_extra_skill_rows": tables["VehicleAirDropExtraSkillDataTable"]["rows"],
        "loading_registry_rows": selected_loads, "supplemental_override_checks": overrides,
        "limitations": [
            "Native code and live gameplay were not executed. Exact scattering, timing origins and runtime availability remain unverified.",
            "HasCampSkillCD=false prevents treating the stored CampSkillCD value alone as an enabled cooldown.",
            "MaxCampUseNum, MaxCount and ConfigAvaliableCount are distinct fields; exact lifetime/concurrency scopes have not been recovered.",
            "-1 sentinel values are preserved without assigning unverified runtime semantics.",
            "Default and MapID=602 overrides are recorded separately; neither is a guarantee that all vehicle types are selectable in every stage/camp.",
            "BasicBuff and Buff tables are partial value decodes with verified row/tag boundaries. Relevant skipped fields are listed; DOT damage per tick is not recovered.",
            "Night-vision blueprint references were not found among the selected indexed assets. Night vision and thermobaric default camps are disabled.",
            "One thermobaric visual rotation-map property failed decoding; independently tagged damage and effect-radius values were preserved.",
        ],
        "verified_source_files": list(sources.values()),
    }
    target = OUT / "pc-other-field-supports.json"
    target.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", "utf-8")
    print(json.dumps({"evidence": str(target), "verified_files": len(sources),
                      "selected_rank_skills": list(rank_rows), "supplemental_matching_rows": sum(len(x["matches"]) for x in overrides)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
