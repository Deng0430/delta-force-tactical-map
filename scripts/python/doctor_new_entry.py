"""Read-only new-entry verification; never execute a resource extraction or modify original evidence."""
import argparse
import ast
import importlib
import importlib.util
import json
from pathlib import Path
import re
import site
import struct
import sys

from deltaforce_paths import APP_2D, APP_3D, CURATED, PYTHON_ENV, PYTHON_KIND, CONDA_BASE, RESOURCE_ROOT, WORKSPACE_ROOT, resource_path, resolve_recorded_path

def run():
    checks = []
    def check(label, condition):
        if not condition:
            raise AssertionError(label)
        checks.append(label)
    check('new canonical interpreter', Path(sys.prefix).resolve() == PYTHON_ENV.resolve())
    if PYTHON_KIND == 'conda':
        check('dedicated Conda environment, not base', (PYTHON_ENV / 'conda-meta/history').is_file() and CONDA_BASE is not None and PYTHON_ENV.resolve() != CONDA_BASE.resolve())
        base_site = (CONDA_BASE / ('Lib/site-packages' if sys.platform == 'win32' else 'lib')).resolve()
        check('isolated from Conda base and user site packages', not site.ENABLE_USER_SITE and all(Path(p).resolve() != base_site for p in sys.path if p))
    else:
        check('isolated from base/user site packages', sys.prefix != sys.base_prefix and not site.ENABLE_USER_SITE and 'include-system-site-packages = false' in (PYTHON_ENV / 'pyvenv.cfg').read_text())
    for name in ['numpy', 'scipy', 'numba', 'PIL', 'cv2', 'matplotlib', 'shapely', 'capstone', 'texture2ddecoder', 'pycolmap']:
        module = importlib.import_module(name)
        check('isolated import ' + name, Path(module.__file__).resolve().is_relative_to(PYTHON_ENV.resolve()))
    scripts = list((APP_2D / 'scripts').glob('*.py')) + list((APP_3D / 'scripts').glob('*.py'))
    for file in scripts:
        tree = ast.parse(file.read_text(encoding='utf-8-sig'))
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                value = re.sub('/+', '/', node.value.replace('\\', '/'))
                if re.match(r'^D:/Programming/(map-tools|map-tool-3D)(/|$)', value, re.I):
                    raise AssertionError('Old path literal still active: ' + str(file))
    check('all Python scripts parse and no active old project path literal', bool(scripts))
    for directory in [APP_2D / 'scripts', APP_3D / 'scripts']:
        for file in directory.iterdir():
            if file.suffix in {'.cjs', '.ps1', '.cmd', '.bat'}:
                check('no old dependency ' + file.relative_to(WORKSPACE_ROOT).as_posix(), not re.search(r'D:[/\\]+Programming[/\\]+(?:map-tools|map-tool-3D)(?:[/\\]|[\x27\x22])', file.read_text(encoding='utf-8-sig'), re.I))
    for app in [APP_2D, APP_3D]:
        check(str(app.relative_to(WORKSPACE_ROOT)) + ' curated source alias', (app / 'source').resolve() == CURATED.resolve())
    sys.path.insert(0, str(APP_3D / 'scripts'))
    for name in ['inspect_android_apk', 'list_plain_pak_assets', 'scan_deltaforce_pak_records', 'extract_plain_game_resources', 'read_plain_unreal_packages', 'probe_static_mesh_buffers']:
        importlib.import_module(name)
        check('read-only parser import ' + name, True)
    from list_plain_pak_assets import Cursor
    check('bounded parser primitive', Cursor(struct.pack('<I', 1234)).number('I') == 1234)
    from project_paths import legacy_path
    old = 'D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/maps/trench/exports/trench-pc-textured.blend'
    check('historical label resolves without old project directory', legacy_path(old) == resource_path('pc-1.101.37119.18/maps/trench/exports/trench-pc-textured.blend') and legacy_path(old).is_file())
    check('historical source label resolves to shared library', resolve_recorded_path('D:/Programming/map-tools/source/README.md') == CURATED / 'README.md')
    check('historical android-static-analysis root', legacy_path('android-static-analysis') == resource_path())
    catalog = json.loads((APP_3D / 'launchers/models.json').read_text(encoding='utf-8'))
    check('nine retained model targets exist', len(catalog['models']) == 9 and all((APP_3D / m['file']).is_file() for m in catalog['models']))
    missing = [name for name in ['recover_common_tables', 'analyze_pc_commander', 'adapt_lua_bytecode', 'read_lua_constants'] if importlib.util.find_spec(name) is None]
    return {'status': 'ready-with-historical-parser-gaps' if missing else 'ready', 'workspace': str(WORKSPACE_ROOT), 'python': sys.executable, 'pythonKind': PYTHON_KIND, 'resources': str(RESOURCE_ROOT), 'passed': len(checks), 'checks': checks, 'missingHistoricalHelpers': missing, 'completeHistoricalExtractionToolchain': not missing, 'originalResourceFilesModified': False}

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--require-historical-parsers', action='store_true')
    parser.add_argument('--verbose', action='store_true')
    args = parser.parse_args()
    result = run()
    output = json.dumps(result, ensure_ascii=False, indent=2)
    print(output if args.verbose else json.dumps({k: v for k, v in result.items() if k != 'checks'}, ensure_ascii=False, indent=2))
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(output + '\n', encoding='utf-8')
    if args.require_historical_parsers and result['missingHistoricalHelpers']:
        raise SystemExit(2)
