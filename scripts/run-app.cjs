const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process')
const root = path.resolve(__dirname, '..')
const [app, task, ...extra] = process.argv.slice(2)
if (!['2d', '3d'].includes(app)) throw Error('Choose 2d or 3d')
const cwd = path.join(root, 'apps', app)
let command = process.execPath, args
if (task === 'test' && app === '2d') {
  const tests = fs.readdirSync(path.join(cwd, 'scripts')).filter(f => /^test-.*\.cjs$/.test(f)).sort()
  args = ['--test', '--test-concurrency=1', ...tests.map(f => path.join('scripts', f)), ...extra]
} else {
  const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'))
  if (!pkg.scripts[task]) throw Error(`Unknown ${app} command: ${task}`)
  const npm = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  if (!fs.existsSync(npm)) throw Error('Run this command through npm from the workspace root')
  args = [npm, 'run', task]
  if (extra.length) args.push('--', ...extra)
  else if (task === 'build' && app === '2d') args.push('--', '--mode', 'release')
}
const child = spawn(command, args, { cwd, stdio: 'inherit', env: process.env })
child.on('error', e => { console.error(e); process.exitCode = 1 })
child.on('exit', (code, signal) => { if (signal) process.kill(process.pid, signal); else process.exitCode = code ?? 1 })
