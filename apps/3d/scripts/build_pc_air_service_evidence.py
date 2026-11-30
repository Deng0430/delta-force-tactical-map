"""Verify PC air-service placements and explicitly record missing map packages."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "resources/pc-1.101.37119.18"
NAMED = ROOT / "named-commander-resources"
OUT = ROOT / "air-vehicle-service-audit"
INSTALL = Path("D:/Delta Force/Delta Force")


def read(path):
    return json.loads(path.read_text("utf-8"))


def main():
    manifest = read(NAMED / "extraction-manifest.json")
    bindings = read(OUT / "map-bindings.json")
    blueprint = read(OUT / "BP_VehicleSupplyStation_Air.json")
    projection = read(OUT / "MapInfoConfig_Dday_Breakthrough.json")
    scanned = []
    matching = []
    sources = {}

    def verify_entry(entry):
        path = NAMED / entry["file"]
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        assert digest == entry["sha256"], path
        sources[entry["file"]] = {"file": str(path.resolve()), "asset": entry["path"],
                                  "pak": entry["pak"], "sha256": digest}

    def verify_package(data):
        source = data["source"]
        verify_entry(source)
        assert data["header_sha256"] == source["sha256"]
        payload_path = (NAMED / source["file"]).with_suffix(".uexp")
        entry = next(x for x in manifest.values() if NAMED / x["file"] == payload_path)
        verify_entry(entry)
        assert data["payload_sha256"] == entry["sha256"]

    tables = read(NAMED / "decoded-tables.json")
    for name in ["MapConfig", "MatchModeDataConfig", "MapPakSelectorTable"]:
        table = next(x for x in tables if x["path"].endswith("/" + name + ".uasset"))
        assert table["end_verified"] and not table["unknown_fields"]
        entry = next(x for x in manifest.values() if x["path"] == table["path"])
        verify_entry(entry)
        assert table["header_sha256"] == entry["sha256"]
        payload = (NAMED / entry["file"]).with_suffix(".uexp")
        payload_entry = next(x for x in manifest.values() if NAMED / x["file"] == payload)
        verify_entry(payload_entry)
        assert table["payload_sha256"] == payload_entry["sha256"]

    for entry in manifest.values():
        if entry["path"].endswith(".umap") and "Skyline" in entry["path"]:
            data = (NAMED / entry["file"]).read_bytes()
            assert hashlib.sha256(data).hexdigest() == entry["sha256"]
            scanned.append({"asset": entry["path"], "sha256": entry["sha256"]})
            if b"BP_VehicleSupplyStation_Air" in data:
                matching.append(entry["path"])
    assert len(scanned) == 930 and len(matching) == 2
    verify_package(blueprint)
    verify_package(projection)
    verify_package(read(OUT / "Dday_Breakthrough.json"))
    verify_entry(bindings["localization_source"])
    defaults = next(x["values"] for x in blueprint["exports"] if x["name"] == "Default__BP_VehicleSupplyStation_Air_C")
    box = next(x["values"] for x in blueprint["exports"] if x["name"] == "Box_GEN_VARIABLE")
    hud = next(x["values"] for x in blueprint["exports"] if x["name"] == "ShowInteractorHUDBox_GEN_VARIABLE")
    assert defaults["ChildMarkerType"] == "EInteractorMarkerType::Interactor_AirVehicleRecoveryMarker"
    stations = []
    for stem in ["GameplayInterActors_x2_y4_0", "GameplayInterActors_x5_y2_3"]:
        package = read(OUT / (stem + ".json"))
        verify_package(package)
        assert not package["failures"]
        by_path = {x["object_path"]: x for x in package["exports"]}
        for actor in package["exports"]:
            if actor["class"] != "/Game/BluePrints/Interact/BP_VehicleSupplyStation_Air.BP_VehicleSupplyStation_Air_C":
                continue
            root = by_path[actor["values"]["RootComponent"]]
            transform = root["values"]
            assert not transform.get("AttachParent")
            assert transform.get("RelativeRotation", [0, 0, 0]) == [0, 0, 0]
            assert transform.get("RelativeScale3D", [1, 1, 1]) == [1, 1, 1]
            location = transform["RelativeLocation"]
            instance_box = by_path[actor["values"]["Box"]]["values"]
            extent = instance_box.get("BoxExtent", box["BoxExtent"])
            offset = instance_box.get("RelativeLocation", box["RelativeLocation"])
            stations.append({
                "actor": actor["name"], "class": actor["class"], "source": package["source"],
                "actor_origin_ue_cm": location, "actor_origin_ue_m": [x / 100 for x in location],
                "box_extent_local_m": [x / 100 for x in extent],
                "box_local_offset_m": [x / 100 for x in offset],
                "box_center_m_under_serialized_default_transform": [(x + y) / 100 for x, y in zip(location, offset)],
                "serialized_placement_verified": True, "runtime_stage_and_camp_activation_verified": False,
                "altitude_is_ground_clearance": False,
            })
    assert len(stations) == 2
    expected_chunks = {601: 92, 603: 98, 608: 128, 611: 127, 612: 175, 613: 174, 616: 187}
    installed = list((INSTALL / "DeltaForce").rglob("*.pak"))
    maps = []
    for row in bindings["commander_maps"]:
        chunk = expected_chunks[row["map_id"]]
        files = [str(p) for p in installed if f"pakchunk{chunk}-" in p.name]
        maps.append({**row, "primary_map_chunk": chunk, "installed_primary_chunk_files": files,
                     "placement_result": "two_air_station_placements_in_shared_Skyline_streaming_levels" if row["map_id"] == 616 else "coordinates_unavailable_primary_map_package_missing"})
    assert all(x["installed_primary_chunk_files"] for x in maps if x["map_id"] == 616)
    assert not any(x["installed_primary_chunk_files"] for x in maps if x["map_id"] != 616)
    result = {
        "date": "2026-11-12", "platform": "PC", "resource_version": "1.101.37119.18.19",
        "installation": str(INSTALL), "requested_map_results": maps, "skyport_air_stations": stations,
        "air_station_default_values": defaults, "air_station_box_template": box,
        "hud_box_template": hud, "blueprint_parser_failures": blueprint["failures"],
        "native_skyport_map_projection": projection["exports"][0]["values"],
        "world_to_map_tool_projection_verified": False,
        "header_search": {"headers_checked": len(scanned), "air_station_matching_headers": matching,
                          "coverage_scope": "Skyline-named vehicle/interactor/gameplay/supply/repair level headers in the installed pakchunk187", "headers": scanned},
        "limitations": [
            "Placements are in shared Skyline streaming cells; Commander MapID=616 binds Dday_Breakthrough. Per-stage/camp runtime activation was not recovered.",
            "The other six requested maps have configuration records but their primary map chunks are not installed. Common tables and the existing Colosseum configuration archive do not supply these station coordinates.",
            "Actor Z is serialized UE elevation, not height above terrain.",
            "Native minimap scene rotation is 90 degrees. Existing map-tool basemap alignment was not validated, so no unverified 2D coordinates are published.",
            "Box extents are half sizes in the blueprint. Computed box centers assume the serialized default rotation/scale without runtime changes.",
            "One GameplayTagContainer property on the air blueprint is not decoded; it does not invalidate separately read coordinates, marker type, CDTime or box dimensions.",
        ],
        "verified_source_files": list(sources.values()), "game_started": False,
    }
    path = OUT / "pc-air-service-locations.json"
    path.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", "utf-8")
    print(json.dumps({"evidence": str(path), "skyport_stations": [x["actor_origin_ue_m"] for x in stations],
                      "missing_primary_map_chunks": [x["primary_map_chunk"] for x in maps if not x["installed_primary_chunk_files"]],
                      "verified_source_files": len(sources)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
