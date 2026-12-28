const { spawn, spawnSync } = require('node:child_process')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function main() {
  const children = []
  try {
    for (const app of ['2d', '3d']) {
      let output = ''
      const child = spawn(process.execPath, [path.join(root, 'scripts/run-app.cjs'), app, 'dev', '--host', '127.0.0.1', '--port', app === '2d' ? '5173' : '5174', '--strictPort'], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
      children.push(child)
      child.stdout.on('data', b => { output += b }); child.stderr.on('data', b => { output += b })
      let ready = false
      for (let i = 0; i < 300; i++) {
        if (output.includes('Local:')) { ready = true; break }
        if (child.exitCode !== null) throw Error(`Dev ${app} exited: ${output}`)
        await delay(100)
      }
      if (!ready) throw Error(`Dev ${app} timed out: ${output}`)
      const base = `http://127.0.0.1:${app === '2d' ? '5173' : '5174'}`
      for (const url of ['/', '/mode-config.html', '/src/main.tsx', '/maps/trench-surfaces-v4/manifest.json', ...(app === '3d' ? ['/scene/trench/compact/manifest.json'] : [])]) {
        const response = await fetch(base + url, { signal: AbortSignal.timeout(30000) })
        assert.equal(response.status, 200, `${app} ${url}`)
        assert.ok((await response.text()).length > 20)
      }
      console.log(`PASS ${app}: independent root command, app/editor entry, transformed module and local map resources`)
    }
  } finally {
    // Only terminate process trees created by this test, never unrelated services.
    for (const child of children) if (child.exitCode === null && child.pid) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      else child.kill('SIGTERM')
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
