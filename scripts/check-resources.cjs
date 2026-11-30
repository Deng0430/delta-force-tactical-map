const fs = require('node:fs'), path = require('node:path')
const root = path.resolve(__dirname, '..')
const shared = process.env.DELTAFORCE_RESOURCES_DIR || path.resolve(root, '..', 'delta-force-resources')
const checks = [
  ['2D extracted resources', path.join(root, 'apps/2d/source'), path.join(shared, 'curated')],
  ['3D extracted resources', path.join(root, 'apps/3d/source'), path.join(shared, 'curated')],
  ['3D legacy resource paths', path.join(root, 'apps/3d/resources'), path.join(shared, 'compat/3d-resources')],
]
let failed = false
for (const [label, alias, expected] of checks) {
  try {
    if (fs.realpathSync(alias).toLowerCase() !== fs.realpathSync(expected).toLowerCase()) throw Error('Resource target mismatch')
    console.log(`OK ${label}: ${fs.realpathSync(alias)}`)
  } catch (e) { failed = true; console.error(`FAIL ${label}: ${e.message}`) }
}
if (failed) process.exitCode = 1
