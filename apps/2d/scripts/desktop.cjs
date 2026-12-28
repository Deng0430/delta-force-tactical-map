const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const env = { ...process.env }
env.CARGO_BUILD_JOBS ??= '1'
env.RAYON_NUM_THREADS ??= '2'
const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
env[pathKey] = `${path.dirname(process.execPath)}${path.delimiter}${env[pathKey] ?? ''}`
// Prefer a project-local toolchain when present; standard rustup installations work too.
const localCargo = path.join(root, '.tools/cargo')
if (fs.existsSync(path.join(localCargo, 'bin/cargo.exe'))) {
  env.CARGO_HOME = localCargo
  env.RUSTUP_HOME = path.join(root, '.tools/rustup')
  env[pathKey] = `${path.join(localCargo, 'bin')}${path.delimiter}${env[pathKey]}`
}
const args = process.argv.slice(2)
const result = spawnSync(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), ...args], {
  cwd: root, env, stdio: 'inherit',
})
if (result.error) { console.error(result.error); process.exit(1) }
if (result.status !== 0) process.exit(result.status ?? 1)
if (args[0] === 'build' && process.platform === 'win32' && !args.includes('--no-bundle')) {
  const bundle = path.join(root, 'src-tauri/target/release/bundle/nsis')
  const version = require('../package.json').version
  const installers = fs.readdirSync(bundle).filter((name) => name.endsWith('-setup.exe') && name.split('_').at(-2) === version)
  if (installers.length !== 1) throw new Error(`Expected exactly one Windows NSIS installer for ${version}`)
  const unified = args.includes('src-tauri/tauri.unified.conf.json')
  const dir = unified ? path.resolve(root,'../../release',version) : path.join(root,'release')
  const output = path.join(dir, `deltaforce-tactical-map-${version}-webview2-setup.exe`)
  fs.mkdirSync(path.dirname(output), { recursive: true })
  fs.copyFileSync(path.join(bundle, installers[0]), output)
  console.log(`Windows WebView2 installer: ${output}`)
}
