const fs = require('node:fs'), path = require('node:path')
const WORKSPACE_ROOT = path.resolve(__dirname, '..')
const APP_2D = path.join(WORKSPACE_ROOT, 'apps/2d')
const APP_3D = path.join(WORKSPACE_ROOT, 'apps/3d')
const RESOURCE_ROOT = path.resolve(process.env.DELTAFORCE_RESOURCES_DIR || path.join(WORKSPACE_ROOT, '../delta-force-resources'))
const runtimeFile = path.join(WORKSPACE_ROOT, 'tools/python/runtime.local.json')
const runtime = fs.existsSync(runtimeFile) ? JSON.parse(fs.readFileSync(runtimeFile, 'utf8').replace(/^\uFEFF/, '')) : {}
const PYTHON_ENV = path.resolve(WORKSPACE_ROOT, process.env.DELTAFORCE_PYTHON_ENV || runtime.prefix || path.join(APP_3D, '.venv'))
const PYTHON_KIND = fs.existsSync(path.join(PYTHON_ENV, 'conda-meta/history')) ? 'conda' : 'venv'
if (!process.env.DELTAFORCE_PYTHON_ENV && runtime.kind && runtime.kind !== PYTHON_KIND) throw Error('Configured Python environment is missing or has the wrong type; check tools/python/runtime.local.json')
const CONDA_EXE = process.env.DELTAFORCE_CONDA_EXE || runtime.condaExe || process.env.CONDA_EXE
const CONDA_BASE = process.env.DELTAFORCE_CONDA_BASE_PREFIX || runtime.basePrefix || process.env.CONDA_ROOT
module.exports = { WORKSPACE_ROOT, APP_2D, APP_3D, RESOURCE_ROOT, PYTHON_ENV, PYTHON_KIND, CONDA_EXE, CONDA_BASE }
