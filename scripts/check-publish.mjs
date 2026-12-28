// Read the index, not the working tree: catches even "git add -f" and staged
// files that have since been removed locally. Only locked scene blobs may ship.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { THREE_MAP_IDS } from '../apps/3d/src/config/mapSceneRegistry.ts'
const root = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 ** 2, encoding: 'utf8' })
const sceneRoot = 'apps/3d/public/scene/'
const lockPath = 'apps/3d/scene-assets.lock.json'
const limit = 20 * 1024 ** 2
function isRuntimeFile(relative) {
  if (relative === 'trench/interactors/zipline-buffers-v1.json') return true
  if (/^vehicles\/[a-z0-9_-]+\.json$/.test(relative)) return true
  const map = relative.split('/')[0]
  const prefix = map === 'trench' ? 'trench/compact/' : map + '/'
  return THREE_MAP_IDS.has(map) && relative.startsWith(prefix)
    && /^(?:(?:ground|color)\.webp|(?:manifest|height|models(?:-\d+)?)\.json)$/.test(relative.slice(prefix.length))
}
export function forbidden(name, scenes = {}) {
  if (name.startsWith(sceneRoot)) {
    const relative = name.slice(sceneRoot.length)
    return !Object.hasOwn(scenes, relative) || !isRuntimeFile(relative)
  }
  return /(?:^|\/)(?:source|resources|node_modules|\.tools|\.venv|dist(?:-unified|-pages)?|release|tmp|\.gradle|src-tauri\/target|android\/app\/(?:build|src\/main\/assets)|public\/scene|runtime\/3d)\//i.test(name)
    || /\.(?:apk|aab|exe|msi|zip|7z|rar|jks|keystore|key|pfx|p12|glb|gltf|fbx|blend|pak|ucas|utoc|uasset|umap|ubulk|uexp)$/i.test(name)
    || /(?:^|\/)(?:\.env(?!\.example$)(?:\..*)?|local\.properties|signing\.properties|keystore\.properties)$/.test(name)
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const changes = new Set(git('diff', '--cached', '--diff-filter=ACMRT', '--name-only', '-z').split('\0').filter(Boolean))
  const problems = []
  const scenes = JSON.parse(git('show', ':' + lockPath))
  if (!scenes || typeof scenes !== 'object' || Array.isArray(scenes) || !Object.keys(scenes).length)
    throw Error('三维运行资源清单为空或格式错误：' + lockPath)
  const missing = new Set(Object.keys(scenes))
  for (const entry of git('ls-files', '--stage', '-z').split('\0')) {
    if (!entry) continue
    const tab = entry.indexOf('\t'), name = entry.slice(tab + 1)
    if (forbidden(name, scenes)) problems.push('禁止发布：' + name)
    else if (name.startsWith(sceneRoot)) {
      const [mode, id, stage] = entry.slice(0, tab).split(' ')
      const relative = name.slice(sceneRoot.length)
      if (mode !== '100644' || stage !== '0' || !missing.delete(relative)) {
        problems.push('场景文件必须为普通文件：' + name)
        continue
      }
      if (Number(git('cat-file', '-s', id)) >= limit) {
        problems.push('场景单文件达到 20 MiB：' + name)
        continue
      }
      const blob = execFileSync('git', ['cat-file', 'blob', id], { cwd: root, maxBuffer: limit })
      if (createHash('sha256').update(blob).digest('hex') !== scenes[relative])
        problems.push('场景文件与发布清单不一致：' + name)
    } else if (changes.has(name)) {
      const [mode, id] = entry.slice(0, tab).split(' ')
      if (mode === '120000' || mode === '160000') problems.push('请检查链接：' + name)
      else if (Number(git('cat-file', '-s', id)) >= limit) problems.push('新增单文件达到 20 MiB：' + name)
    }
  }
  for (const name of missing) problems.push('未跟踪运行资源：' + name)
  if (problems.length) throw Error(problems.slice(0, 20).join('\n') + '\n共 ' + problems.length + ' 项需处理。')
  console.log('已核对 ' + Object.keys(scenes).length + ' 个三维运行文件的 Git 索引内容与 SHA-256。')
  console.log('Git 检查通过：已检查索引中的禁用路径及 ' + changes.size + ' 个待提交的新增/修改文件。')
}
