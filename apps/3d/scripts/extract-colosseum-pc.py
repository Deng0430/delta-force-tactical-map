"""Extract current PC Colosseum gameplay resources and keep source provenance."""
from pathlib import Path as _WorkspacePath
import sys as _workspace_sys
_workspace_sys.path.insert(0, str(_WorkspacePath(__file__).resolve().parent))
from workspace_paths import APP_2D, APP_3D, CURATED, resource_path

from collections import Counter
import gzip
import hashlib
import json
from pathlib import Path
import re
import struct
import sys

sys.dont_write_bytecode = True

import numpy as np

APP = Path(__file__).resolve().parents[1]
ROOT = APP / "tmp/pc-colosseum-audit-20261111"
OUT = APP / "source/PC提取资源/斗兽场"
TOOLS = Path(str(APP_3D / 'scripts'))
NAMED = TOOLS.parent / "resources/pc-1.101.37119.18/named-commander-resources"
sys.path.insert(0, str(TOOLS))
sys.stdout.reconfigure(encoding="utf-8")

import extract_pc_trench as extraction
from inspect_cracked_detail import component_matrix
from read_plain_unreal_packages import read_package, read_properties
from recover_pc_commander_config import PcTableDecoder
from list_plain_pak_assets import Cursor


class GameplayDecoder(PcTableDecoder):
    def value(self, tag, depth):
        if tag["type"] == "StructProperty" and tag.get("struct") == "Matrix" and tag["size"] == 64:
            return np.asarray(struct.unpack_from("<16f", self.data, tag["data_offset"])).reshape(4, 4).tolist()
        if tag["type"] == "ArrayProperty" and tag["inner_type"] == "StructProperty" and tag["size"] > 4:
            cursor = Cursor(self.data, tag["data_offset"])
            end = cursor.pos + tag["size"]
            count = cursor.number("i")
            self.fname(cursor)
            kind = self.fname(cursor)
            size, array_index, native = cursor.number("i"), cursor.number("i"), self.fname(cursor)
            cursor.read(16)
            guid = cursor.number("B")
            if native == "Matrix":
                assert kind == "StructProperty" and array_index == guid == 0
                assert size == count * 64 and cursor.pos + size == end
                return [np.asarray(struct.unpack_from("<16f", cursor.read(64))).reshape(4, 4).tolist() for _ in range(count)]
        return super().value(tag, depth)


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", "utf-8")


def read_json(path):
    return json.loads(path.read_text("utf-8"))


def extract_selected_assets():
    extraction.OUT = OUT / "原始资源"
    extraction.OUT.mkdir(parents=True, exist_ok=True)
    assets = extraction.Assets()
    # WeGame may finish downloading a map Pak into package_cache before moving it
    # into DeltaForce/PackContent. Read and verify that named Pak in place too.
    cache_failures = []
    for source in sorted((extraction.GAME / "rail_files/package_cache/DeltaForce").rglob("*.pak")):
        relative = source.relative_to(extraction.GAME).as_posix()
        stat = source.stat()
        token = hashlib.sha256(relative.encode()).hexdigest()[:20]
        cache = OUT / "来源与校验/补充索引" / (token + ".json.gz")
        cache.parent.mkdir(parents=True, exist_ok=True)
        if cache.exists():
            with gzip.open(cache, "rt", encoding="utf-8") as handle:
                index = json.load(handle)
            assert stat.st_size == index["pak_bytes"] and stat.st_mtime_ns == index["source_mtime_ns"]
        else:
            try:
                with source.open("rb") as handle:
                    index, _ = assets.reader.read_index(handle, {
                        "name": relative, "offset": 0, "size_bytes": stat.st_size,
                        "container": "PC_installation_package_cache",
                    }, assets.keys)
            except ValueError as error:
                cache_failures.append({"file": relative, "bytes": stat.st_size, "error": str(error)})
                continue
            index["source_mtime_ns"] = stat.st_mtime_ns
            with gzip.open(cache, "wt", encoding="utf-8") as handle:
                json.dump(index, handle, ensure_ascii=False)
        assets.files.append(cache)
    catalog, verified = [], []
    interest = re.compile(
        r"(?:/Maps/Colosseum_Breakthrough/|/Maps/Colosseum_Commander/|"
        r"/MapInfoConfig_Colosseum_Breakthrough\.|/Colosseum.*(?:Map|MiniMap)|"
        r"/T_ColosseumBreakthroughBigmap\.|/ClipMap_Colosseum(?:/|\.))", re.I)
    for file in assets.files:
        with gzip.open(file, "rt", encoding="utf-8") as handle:
            index = json.load(handle)
        source = extraction.GAME / index["pak"]
        stat = source.stat()
        assert stat.st_size == index["pak_bytes"] and stat.st_mtime_ns == index["source_mtime_ns"]
        verified.append({key: index[key] for key in (
            "pak", "pak_bytes", "source_mtime_ns", "primary_sha256", "directory_sha256",
            "primary_sha1_verified", "directory_sha1_verified")})
        for entry in index["matches"]:
            if interest.search(entry["path"]):
                catalog.append({**entry, "pak": index["pak"]})
    write_json(OUT / "来源与校验/相关资源目录.json", {
        "verified_pc_paks": verified, "assets": catalog, "unreadable_cached_paks": cache_failures,
    })
    selected_bases = [
        "../../../DeltaForce/Content/Maps/Colosseum_Breakthrough/Colosseum_Breakthrough",
        "../../../DeltaForce/Content/Maps/Colosseum_Breakthrough/T_ColosseumBreakthroughBigmap",
        "../../../DeltaForce/Content/BluePrints/Map/MapInfoConfig/MapInfoConfig_Colosseum_Breakthrough",
        "../../../DeltaForce/Content/BluePrints/Map/Textures/Colosseum/ClipMap_Colosseum",
    ]
    wanted = [base + suffix for base in selected_bases for suffix in (".umap", ".uasset", ".uexp", ".ubulk")]
    assets.lookup(wanted=wanted)
    for path in wanted:
        entry = assets.entries.get(path.casefold())
        if entry:
            assets.extract(entry)
    write_json(assets.manifest_path, assets.manifest)
    print(json.dumps({"verified_current_pc_paks": len(verified), "catalog_entries": len(catalog),
                      "extracted_files": len(assets.manifest)}, ensure_ascii=False), flush=True)
    return assets


def extract_gameplay(assets, source_platform="PC installation"):
    manifest = assets.manifest
    base = "../../../DeltaForce/Content/Maps/Colosseum_Breakthrough/Colosseum_Breakthrough"
    source = extraction.OUT / manifest[(base + ".umap").casefold()]["file"]
    header, data = source.read_bytes(), source.with_suffix(".uexp").read_bytes()
    package, fname, resolve = read_package(header)
    assert data.endswith(bytes.fromhex("c1832a9e"))
    assert max(e["serial_offset"] + e["serial_size"] for e in package["exports"]) - len(header) + 4 == len(data)
    decoder = GameplayDecoder(package, data, fname, resolve)
    decoded, paths, failures = {}, {}, []
    for index, export in enumerate(package["exports"], 1):
        start = export["serial_offset"] - len(header)
        end = start + export["serial_size"]
        tags, after = read_properties(data, start, end, fname, resolve)
        export["properties"] = tags
        export["native_offset"] = after
        paths[resolve(index)] = index
        fields = {}
        for tag in tags:
            if tag["name"] in ("SplineCurves", "TriangleList", "BodyInstance"):
                continue
            try:
                fields[tag["name"]] = decoder.value(tag, 0)
            except Exception as error:
                failures.append({"export": index, "actor": export["name"], "property": tag["name"], "error": str(error)})
        decoded[index] = fields

    def idx(reference):
        if reference in paths:
            return paths[reference]
        if ":" in reference:
            asset, suffix = reference.split(":", 1)
            key = asset.rsplit(".", 1)[-1] + "." + suffix
            if key in paths:
                return paths[key]
        raise ValueError("Unresolved local reference " + reference)

    def point(index):
        root = decoded[index].get("RootComponent")
        component = idx(root) if root else index
        return component_matrix(package, component)[:3, 3].tolist()

    regions = []
    auxiliary_regions = []

    def region(owner, field, kind, stage, label, supplemental=False):
        reference = decoded[owner].get(field)
        if not isinstance(reference, str):
            return None
        component = idx(reference)
        export = package["exports"][component - 1]
        tag = next((p for p in export["properties"] if p["name"] == "SplineCurves"), None)
        if tag is None:
            if supplemental:
                auxiliary_regions.append({"stage": stage, "kind": kind, "label": label,
                                          "actor": package["exports"][owner - 1]["name"],
                                          "reference_field": field, "component_path": reference,
                                          "available": False, "reason": "No serialized spline override"})
                return None
            failures.append({"export": component, "property": "SplineCurves", "error": "No serialized spline override"})
            return None
        curves = decoder.value(tag, 0)
        points = curves["Position"]["Points"]
        modes = sorted({p["InterpMode"] for p in points})
        if modes != ["CIM_Linear"]:
            raise ValueError("Nonlinear spline requires sampling " + str(modes))
        local = np.asarray([p["OutVal"] for p in points], dtype=float)
        matrix = component_matrix(package, component)
        world = local @ matrix[:3, :3].T + matrix[:3, 3]
        cached = decoded[component].get("WorldSplinePoint")
        difference = None
        if isinstance(cached, list) and len(cached):
            cached_array = np.asarray(cached, dtype=float)
            if cached_array.shape == world.shape:
                difference = float(np.max(np.abs(cached_array - world)))
            if difference is None or difference > 0.1:
                failures.append({"export": component, "property": "WorldSplinePoint", "error": "Cached world points disagree", "max_difference_cm": difference})
        result = {
            "stage": stage, "kind": kind, "label": label,
            "actor": package["exports"][owner - 1]["name"], "actor_export": owner,
            "reference_field": field, "component_path": reference, "component_export": component,
            "point_count": len(world), "interpolation_modes": modes,
            "world_xyz_ue_cm": world.tolist(), "world_xyz_m": (world / 100).tolist(),
            "cached_transform_max_difference_cm": difference,
            "explicit_closed_loop": decoded[component].get("bClosedLoop"),
            "available": True,
        }
        (auxiliary_regions if supplemental else regions).append(result)
        return result

    stages, objectives, links, camps = [], [], [], []
    sectors = [(i, e) for i, e in enumerate(package["exports"], 1) if e["class"].endswith(".BP_BattleSector_C")]
    sectors.sort(key=lambda pair: int(decoded[pair[0]]["SectorID"]))
    for ordinal, (index, export) in enumerate(sectors, 1):
        props = decoded[index]
        stage_id = f"S{ordinal}"
        sector_id = props["SectorID"]
        label = props.get("SectorName", {}).get("text", stage_id)
        stage = {"id": stage_id, "sector_id": sector_id, "label": label, "actor": export["name"], "properties": props, "objectives": []}
        region(index, "SectorSplineAreaComponent", "sector_activity", stage_id, label)
        region(index, "ExtraSectorSplineAreaComponent", "sector_extra", stage_id, label, supplemental=True)
        region(index, "DisplaySectorSplineAreaComponent", "sector_display", stage_id, label, supplemental=True)
        for camp_ref in props.get("CampSectors", []):
            camp_index = idx(camp_ref)
            camp = decoded[camp_index]
            camp_key = camp["OwnerCamp"]
            camps.append({"stage": stage_id, "camp": camp_key, "actor": package["exports"][camp_index - 1]["name"], "properties": camp})
            region(camp_index, "SectorSplineAreaComponent", "attack_activity" if camp_key == 0 else "defense_activity", stage_id, label)
            prefix = "attack" if camp_key == 0 else "defense"
            region(camp_index, "HeightSectorSplineAreaComponent", prefix + "_height", stage_id, label, supplemental=True)
            region(camp_index, "DisplaySectorSplineAreaComponent", prefix + "_display", stage_id, label, supplemental=True)
            for hub_ref in camp.get("SpawnAreaHubs", []):
                hub_index = idx(hub_ref)
                hub = decoded[hub_index]
                for spawner_ref in hub.get("VehicleSpawners", []):
                    spawner_index = idx(spawner_ref)
                    links.append({"stage": stage_id, "sector_id": sector_id, "camp": camp_key,
                                  "hub_actor": package["exports"][hub_index - 1]["name"],
                                  "hub_display_fields": {k: v for k, v in hub.items() if "Name" in k},
                                  "hub_world_xyz_ue_cm": point(hub_index),
                                  "spawner_id": decoded[spawner_index]["SpawnerID"],
                                  "spawner_actor": package["exports"][spawner_index - 1]["name"],
                                  "spawner_world_xyz_ue_cm": point(spawner_index)})
        for anchor_ref in props.get("SectorAnchors", []):
            anchor = idx(anchor_ref)
            objective = decoded[anchor]
            icon = objective["NameInIcon"]
            area = region(anchor, "SectorSplineAreaComponent", "objective_capture", stage_id, icon)
            center = idx(objective["CenterActor"]) if objective.get("CenterActor") else anchor
            info = {"stage": stage_id, "icon": icon, "actor": package["exports"][anchor - 1]["name"],
                    "world_xyz_ue_cm": point(center), "properties": objective,
                    "capture_component": area["component_path"] if area else None}
            objectives.append(info)
            stage["objectives"].append(icon)
        stages.append(stage)
    spawners, hubs, refresh, settings = [], [], [], []
    for index, export in enumerate(package["exports"], 1):
        props = decoded[index]
        item = {"actor": export["name"], "actor_export": index, "class": export["class"], "properties": props}
        if "SpawnerID" in props:
            spawners.append({**item, "spawner_id": props["SpawnerID"], "world_xyz_ue_cm": point(index)})
        if export["class"].endswith(".BP_SpawnAreaHub_C"):
            hubs.append({**item, "world_xyz_ue_cm": point(index)})
        if "VehicleRefreshRule" in export["class"]:
            refresh.append(item)
        if export["class"] == "/Script/DFMGameplay.DFMWorldSettings":
            settings.append(item)
    result = {
        "acquired_date": "2026-11-11", "source_platform": source_platform,
        "source_asset": base, "raw_files": [manifest[(base + suffix).casefold()] for suffix in (".umap", ".uexp")],
        "stages": stages, "camps": camps, "objectives": objectives, "regions": regions,
        "auxiliary_regions": auxiliary_regions,
        "vehicle_spawners": spawners, "deployment_hubs": hubs, "deployment_links": links,
        "vehicle_refresh_actors": refresh, "world_settings": settings,
        "decoding_failures": failures, "unknown_fields": {str(k): v for k, v in decoder.unknown.items()},
    }
    write_json(OUT / "区域与据点/PC关卡提取.json", result)
    print(json.dumps({"stages": len(stages), "objectives": len(objectives), "regions": len(regions),
                      "region_kinds": dict(Counter(r["kind"] for r in regions)),
                      "spawners": len(spawners), "deployment_links": len(links),
                      "failures": len(failures), "unknown": result["unknown_fields"]}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    selected = extract_selected_assets()
    main_asset = "../../../deltaforce/content/maps/colosseum_breakthrough/colosseum_breakthrough.umap"
    if main_asset in selected.manifest:
        extract_gameplay(selected)
    else:
        print(json.dumps({"status": "missing-pc-gameplay-level", "asset": main_asset,
                          "geometry_updated": False}, ensure_ascii=False))
