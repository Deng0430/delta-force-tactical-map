// Do not overwrite independent 3D code or duplicate the shared resources.
console.error('整份 2D → 3D 复制同步已停用。两端请在 map-tool/apps 下独立开发；公共能力通过 packages 逐项接入，提取资料由共享资源库提供。')
console.error('检查共享资源：在 map-tool 根目录运行 npm run resources:check。旧同步实现仅以 .txt 保存在 docs/legacy-sync-2d-base.cjs.txt。')
process.exitCode = process.argv.includes('--help') ? 0 : 2
