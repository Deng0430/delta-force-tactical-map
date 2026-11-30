const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process')
const { WORKSPACE_ROOT, APP_3D, RESOURCE_ROOT, PYTHON_ENV, PYTHON_KIND, CONDA_EXE, CONDA_BASE } = require('./workspace-paths.cjs')

function spawnPython(file, args = [], options = {}) {
  const python = path.join(PYTHON_ENV, process.platform === 'win32' ? (PYTHON_KIND === 'conda' ? 'python.exe' : 'Scripts/python.exe') : 'bin/python')
  if (!fs.existsSync(python)) throw Error('Selected Python interpreter is missing; check the local runtime configuration')
  if (PYTHON_KIND === 'conda' && CONDA_BASE && path.resolve(CONDA_BASE).toLowerCase() === PYTHON_ENV.toLowerCase()) throw Error('Use the dedicated map-tool environment, not Conda base')
  const env = { ...process.env, PYTHONUTF8: '1', PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1',
    MPLCONFIGDIR: process.env.MPLCONFIGDIR || path.join(RESOURCE_ROOT, 'tools/python-cache/matplotlib'),
    PYTHONPATH: (options.pythonPaths || [path.join(WORKSPACE_ROOT, 'scripts/python'), path.join(APP_3D, 'scripts')]).join(path.delimiter) }
  delete env.PYTHONHOME
  let command = python, argv = ['-X', 'utf8', file, ...args]
  if (PYTHON_KIND === 'conda') {
    if (!CONDA_EXE || !fs.existsSync(CONDA_EXE)) throw Error('Configure the Conda executable in tools/python/runtime.local.json')
    delete env.VIRTUAL_ENV
    command = CONDA_EXE
    argv = ['run', '--no-capture-output', '--prefix', PYTHON_ENV, 'python', ...argv]
  } else env.VIRTUAL_ENV = PYTHON_ENV
  const child = spawn(command, argv, { cwd: options.cwd || WORKSPACE_ROOT, stdio: 'inherit', env })
  child.on('error', e => { console.error(e); process.exitCode = 1 })
  child.on('exit', code => { process.exitCode = code ?? 1 })
  return child
}
module.exports = { spawnPython }
