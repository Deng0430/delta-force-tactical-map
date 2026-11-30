"""Isolated Skyline profile for the already validated PC resource readers.

Only module globals in this Python process are redirected. Existing Retrowar
sources, delivered models and scripts are never rewritten by this profile.
"""
import sys
import re
import struct

import numpy as np

from project_paths import RESOURCES

sys.dont_write_bytecode = True
ROOT = RESOURCES / 'pc-1.101.37119.18/maps/skyline'
SOURCE = ROOT / 'source-data'
WORK = ROOT / 'material-data'
EXPORT = ROOT / 'exports'
NAME = '天际港'
WORLD = 'Skyline'
VERSION = '1.101.37119.18.19'
PREFIX = '../../../DeltaForce/Content/Maps/BuildMaps_HD/Skyline/'
GROUPS = {'BigMeshGroup', 'MidMeshGroup', 'SmallMeshGroup', 'Landmark',
          'Room', 'Default', 'POIResident', 'Decorations', 'Decorations_HQ'}
PROFILE = dict(id='skyline-light-128-256-v1', albedo_max_pixels=256,
               normal_max_pixels=128, jpeg_quality=85, terrain_inner_pixels=256,
               terrain_gutter_pixels=2, geometry_decimation=False,
               geometry_lod='Validated source LOD: architecture <=50%, props <=25% of highest vertex count; smallest available otherwise')


def configure():
    import extract_pc_trench as extract
    extract.OUT = ROOT
    extract.MAP_PREFIX = PREFIX
    extract.SCENE_GROUPS = GROUPS
    if not hasattr(extract,'_skyline_base_assets'):
        extract._skyline_base_assets=extract.Assets
    class SkylineAssets(extract._skyline_base_assets):
        def extract(self,entry):
            identity=entry['path'].casefold();old=self.manifest.get(identity);expected=None
            if old and old.get('reextractable_after_validated_cache_cleanup') and not (ROOT/old['file']).exists():
                if not old['file'].startswith('raw/'):
                    raise ValueError('Only this map temporary raw assets may be re-extracted')
                expected=old['sha256'];self.manifest.pop(identity)
            path=super().extract(entry)
            if expected and self.manifest[identity]['sha256']!=expected:
                raise ValueError('Re-extracted source differs from retained provenance hash')
            return path
    extract.Assets=SkylineAssets
    import prepare_pc_trench as prepare
    prepare.OUT, prepare.SOURCE = ROOT, SOURCE
    import recover_pc_trench_materials as materials
    materials.OUT, materials.WORK, materials.SOURCE = ROOT, WORK, SOURCE
    import pc_texture_io as texture
    texture.OUT = ROOT
    # DestructibleStaticMesh is a native StaticMesh subclass. Preserve its real
    # class in evidence while sharing the verified render-buffer/material path.
    from read_plain_unreal_packages import read_package
    def static_subclasses(data):
        package, fname, resolve = read_package(data)
        for export in package['exports']:
            if export['class'] == '/Script/Engine.DestructibleStaticMesh':
                export['original_pc_class'] = export['class']
                export['class'] = '/Script/Engine.StaticMesh'
        return package, fname, resolve
    prepare.read_package = materials.read_package = static_subclasses
    original_instances = prepare.instance_matrices
    def skyline_instances(package, export, data):
        try:
            return original_instances(package, export, data)
        except ValueError:
            props = {p['name']: p for p in export['properties']}
            if 'PerInstanceBuildDataIds' not in props:
                raise
            guids = struct.unpack_from('<i', data, props['PerInstanceBuildDataIds']['data_offset'])[0]
            start = export['native_offset']
            end = export['serial_offset']-package['header_size']+export['serial_size']
            choices = []
            for match in re.finditer(b'\x40\x00\x00\x00', data[start:end]):
                at = start+match.start()
                if at+8 > end:
                    continue
                n = struct.unpack_from('<i', data, at+4)[0]
                if not 0 < n <= 10000 or n*2 != guids or at+8+n*64 > end:
                    continue
                value = np.frombuffer(data, '<f4', n*16, at+8).reshape(n,4,4).copy()
                if not np.isfinite(value).all() or not np.allclose(value[:,:,3],[0,0,0,1],atol=1e-6):
                    continue
                axes = value[:,:3,:3]; norms = np.linalg.norm(axes,axis=2)
                if np.any(norms < .001) or np.any(norms > 100) or np.max(np.abs(value[:,3,:3])) > 1e7:
                    continue
                unit = axes/norms[:,:,None]
                if np.max(np.abs(unit@unit.transpose(0,2,1)-np.eye(3))) > .002:
                    continue
                choices.append((at,value.transpose(0,2,1)))
            if len(choices) != 1:
                raise
            at, value = choices[0]
            return value, dict(native_matrix_array_offset=at,instance_count=len(value),
                               per_instance_guid_count=guids,stride=64,
                               serialized_guid_to_matrix_count_ratio=2,
                               affine_and_orthogonal_verified=True)
    prepare.instance_matrices = skyline_instances
    return extract, prepare, materials, texture
