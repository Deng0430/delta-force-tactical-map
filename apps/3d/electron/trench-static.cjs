// Shared by the dev and packaged loopback servers. Scene resources are read
// from disk at request time so a newly published pack doesn't require a restart.
const fs = require('node:fs')
const path = require('node:path')

const types = { '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.bin': 'application/octet-stream' }
const immutable = /^(?:fast-start\/[a-f0-9]{20}\/(?:base|overview)-[a-f0-9]{24}\.json|texture-lods\/blobs\/[a-f0-9]{64}\.png)$/

function serveTrenchAsset(req, res, root, encoded) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return }
  let asset
  try { asset = decodeURIComponent(encoded) } catch { res.writeHead(400).end(); return }
  if (asset.split('/').some(part => !/^[a-z0-9][a-z0-9_.-]*$/i.test(part) || part.endsWith('.') ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    res.writeHead(404).end(); return
  }
  const file = path.join(root, ...asset.split('/'))
  fs.stat(file, (error, stat) => {
    if (res.destroyed) return
    if (error || !stat.isFile()) { res.writeHead(404, { 'Cache-Control': 'no-store' }).end(); return }
    const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`
    const cache = immutable.test(asset.replace(/^trench\//, '')) ? 'public, max-age=31536000, immutable' : 'no-cache'
    const headers = { 'Cache-Control': cache, ETag: etag, 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers).end(); return }
    headers['Content-Length'] = stat.size
    if (req.method === 'HEAD') { res.writeHead(200, headers).end(); return }
    const stream = fs.createReadStream(file)
    stream.once('open', () => { res.writeHead(200, headers); stream.pipe(res) })
    stream.once('error', () => { if (!res.headersSent) res.writeHead(404).end(); else res.destroy() })
    res.once('close', () => stream.destroy())
  })
}

module.exports = { serveTrenchAsset }
