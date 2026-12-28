const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { gzipSync } = require('node:zlib')
const { pathToFileURL } = require('node:url')

const app = path.resolve(__dirname, '..')
const scene = '/scene/trench/'

async function main() {
  const { createServer } = await import('vite')
  const { build } = await import('rolldown')
  const tempRoot = path.join(app, 'tmp')
  await fs.mkdir(tempRoot, { recursive: true })
  const fixture = await fs.mkdtemp(path.join(tempRoot, 'test-scene-serving-'))
  let server
  try {
    const files = path.join(fixture, 'public/scene/trench')
    await fs.mkdir(files, { recursive: true })
    const html = '<!doctype html><html><body>Fallback page</body></html>'
    await fs.writeFile(path.join(fixture, 'index.html'), html)
    await fs.writeFile(path.join(files, 'manifest.json'), '{"version":3}')
    server = await createServer({
      root: fixture,
      configFile: path.join(app, 'vite.config.ts'),
      server: { host: '127.0.0.1', port: 0, hmr: false, fs: { allow: [fixture] } },
      optimizeDeps: { noDiscovery: true, entries: [] },
      logLevel: 'error',
    })
    await server.listen()
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`
    const fetchFromVite = url => fetch(origin + url, { signal: AbortSignal.timeout(10000) })
    assert.equal((await fetchFromVite('/')).status, 200)
    assert.deepEqual(await (await fetchFromVite(scene + 'manifest.json')).json(), { version: 3 })

    // Publish a directory and a blob after the Vite public-file index was built.
    const catalogUrl = 'texture-lods/new-version/manifest.json', blobUrl = 'texture-lods/blobs/new-image.png'
    const missing = await fetchFromVite(scene + catalogUrl)
    assert.equal(missing.status, 404); assert.doesNotMatch(missing.headers.get('content-type') ?? '', /html/)
    for (const url of [catalogUrl, blobUrl]) await fs.mkdir(path.dirname(path.join(files, url)), { recursive: true })
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j13sAAAAASUVORK5CYII=', 'base64')
    await fs.writeFile(path.join(files, blobUrl), png)
    await fs.writeFile(path.join(files, catalogUrl), JSON.stringify({ previewUrl: blobUrl }))

    const index = await fetchFromVite(scene + catalogUrl)
    assert.equal(index.status, 200); assert.match(index.headers.get('content-type'), /application\/json/)
    assert.equal((await index.json()).previewUrl, blobUrl)
    const blob = await fetchFromVite(scene + blobUrl)
    assert.equal(blob.status, 200); assert.match(blob.headers.get('content-type'), /image\/png/)
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), png)
    const packUrl='fast-start/'+'a'.repeat(20)+'/base-'+'f'.repeat(24)+'.json'
    const envelope={encoding:'gzip-base64',rawBytes:png.length,data:gzipSync(png).toString('base64')}
    const packContent=JSON.stringify(envelope)
    await fs.mkdir(path.dirname(path.join(files,packUrl)),{recursive:true})
    await fs.writeFile(path.join(files,packUrl),packContent)
    const pack=await fetchFromVite(scene+packUrl)
    assert.equal(pack.status,200);assert.match(pack.headers.get('content-type'),/application\/json/)
    assert.doesNotMatch(pack.headers.get('content-disposition')??'',/attachment/i)
    assert.match(pack.headers.get('cache-control'),/immutable/)
    assert.match((await fetchFromVite(scene+'manifest.json')).headers.get('cache-control'),/no-cache/)
    assert.deepEqual(await pack.json(),envelope)
    assert.equal((await fetch(origin+scene+packUrl,{headers:{'If-None-Match':pack.headers.get('etag')}})).status,304)
    assert.equal((await fetch(origin+scene+packUrl,{method:'HEAD'})).headers.get('content-length'),String(Buffer.byteLength(packContent)))
    assert.equal((await fetchFromVite(scene+'%2e%2e%20%2fmissing.json')).status,404)
    console.log('PASS Vite serves newly published scene JSON and PNG without a restart; missing assets are 404 rather than app HTML')
    console.log('PASS JSON-packed scene geometry stays a background request and the live manifest revalidates')
    await server.close(); server = undefined

    const output = path.join(fixture, 'loader.mjs')
    await build({ input: path.join(app, 'src/three/TrenchSceneAssets.ts'), output: { file: output, format: 'esm' }, logLevel: 'silent' })
    const { readSceneJson } = await import(pathToFileURL(output).href)
    const realFetch = globalThis.fetch
    try {
      let returned = new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      globalThis.fetch = async (url, options) => {
        assert.equal(url, scene + catalogUrl); assert.equal(options.headers.Accept, 'application/json')
        return returned
      }
      const mentions = error => error.message.includes(catalogUrl)
      await assert.rejects(readSceneJson(catalogUrl), error => mentions(error) && error.message.includes('返回了网页'))
      returned = new Response(null, { status: 404 })
      await assert.rejects(readSceneJson(catalogUrl), error => mentions(error) && error.message.includes('HTTP 404'))
      returned = new Response(html, { headers: { 'Content-Type': 'application/json' } })
      await assert.rejects(readSceneJson(catalogUrl), error => mentions(error) && error.message.includes('不是有效的 JSON'))
      returned = Response.json({ previewUrl: blobUrl })
      assert.deepEqual(await readSceneJson(catalogUrl), { previewUrl: blobUrl })
    } finally { globalThis.fetch = realFetch }
    console.log('PASS scene loader names the failed asset and distinguishes HTML fallback, HTTP errors and invalid JSON')
  } finally {
    if (server) await server.close()
    const resolvedFixture = await fs.realpath(fixture)
    assert.equal(path.dirname(resolvedFixture), await fs.realpath(tempRoot))
    assert.match(path.basename(resolvedFixture), /^test-scene-serving-[a-z0-9]+$/i)
    await fs.rm(resolvedFixture, { recursive: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
