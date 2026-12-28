// Read the index, not the working tree: catches even "git add -f" and staged
// files that have since been removed locally. Deletions are always allowed.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const root = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 ** 2, encoding: 'utf8' })
export function forbidden(name) {
  return /(?:^|\/)(?:source|resources|node_modules|\.tools|\.venv|dist(?:-unified|-pages)?|release|tmp|\.gradle|src-tauri\/target|android\/app\/(?:build|src\/main\/assets)|public\/scene|runtime\/3d)\//i.test(name)
    || /\.(?:apk|aab|exe|msi|zip|7z|rar|jks|keystore|key|pfx|p12|glb|gltf|fbx|blend|pak|ucas|utoc|uasset|umap|ubulk|uexp)$/i.test(name)
    || /(?:^|\/)(?:\.env(?!\.example$)(?:\..*)?|local\.properties|signing\.properties|keystore\.properties)$/.test(name)
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const changes = new Set(git('diff', '--cached', '--diff-filter=ACMRT', '--name-only', '-z').split('\0').filter(Boolean))
  const problems = []
  for (const entry of git('ls-files', '--stage', '-z').split('\0')) {
    if (!entry) continue
    const tab = entry.indexOf('\t'), name = entry.slice(tab + 1)
    if (forbidden(name)) problems.push('禁止发布：' + name)
    else if (changes.has(name)) {
      const [mode, id] = entry.slice(0, tab).split(' ')
      if (mode === '120000' || mode === '160000') problems.push('请检查链接：' + name)
      else if (Number(git('cat-file', '-s', id)) >= 20 * 1024 ** 2) problems.push('新增单文件达到 20 MiB：' + name)
    }
  }
  if (problems.length) throw Error(problems.slice(0, 20).join('\n') + '\n共 ' + problems.length + ' 项需处理。')
  console.log('Git 检查通过：已检查索引中的禁用路径及 ' + changes.size + ' 个待提交的新增/修改文件。')
}
