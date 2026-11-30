const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..', 'dist')
// Only generated release output is pruned; public/, source/ and Android are untouched.
const retired = ['demo', 'maps/ascent-pc-s5-render-v1', 'maps/ascent-surfaces-v1',
  'maps/flashpoint-surfaces-v1', 'maps/stormeye-surfaces-v1', 'maps/trench-surfaces-v1', 'maps/trench-surfaces-v2',
  'maps/ember-mobile-v1', 'maps/trench-pc-v1']
for (const relative of retired) {
  const target = path.resolve(root, relative)
  if (!target.startsWith(`${root}${path.sep}`)) throw new Error('Invalid generated asset target')
  fs.rmSync(target, { recursive: true, force: true })
}
console.log('Desktop release assets: retained active maps and height packs only.')
