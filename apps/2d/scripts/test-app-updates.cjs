const assert = require('node:assert/strict')
const test = require('node:test')
const { createConfigLoader } = require('./lib/load-config-module.cjs')
const { selectAppUpdate, selectManifestUpdate, isUpdateDeferred, checkAppUpdate, RELEASES_URL, UPDATES_MANIFEST_URL } = createConfigLoader()('src/utils/appUpdates.ts')
const RELEASES_API = 'https://api.github.com/repos/Deng0430/delta-force-tactical-map/releases?per_page=30'

function installer(version, suffix, attributes = {}) {
  return {
    name: 'deltaforce-tactical-map-' + version + '-' + suffix,
    state: 'uploaded', size: 123,
    // The checker must construct its own links rather than use these values.
    browser_download_url: 'https://example.invalid',
    ...attributes,
  }
}

function release(tag, suffixes, attributes = {}) {
  return {
    tag_name: 'v' + tag,
    draft: false, prerelease: false, html_url: 'https://example.invalid',
    assets: suffixes.map(suffix => installer(tag, suffix)),
    ...attributes,
  }
}

function manifest(desktop = '0.3.0-beta.2', android = '0.3.0-beta.1') {
  return { schemaVersion: 1, platforms: {
    desktop: { tag: 'v' + desktop, installer: installer(desktop, 'webview2-setup.exe').name },
    android: { tag: 'v' + android, installer: installer(android, 'android-debug.apk').name },
  } }
}

test('stable installs see newer betas while drafts and missing installers are skipped', () => {
  const releases = [
    release('0.3.0-beta.1', ['webview2-setup.exe']),
    release('0.2.1', ['webview2-setup.exe']),
    release('0.3.0', ['webview2-setup.exe'], { draft: true }),
    release('0.2.9', ['android-debug.apk']),
    release('0.2.11', ['webview2-setup.exe']),
    release('0.3.0-beta.2', ['android-debug.apk'], { prerelease: true }),
    release('nightly', ['webview2-setup.exe']),
  ]
  assert.deepEqual(selectAppUpdate(releases, '0.2.0', 'desktop'), {
    version: '0.3.0-beta.1',
    isPreview: true,
    downloadUrl: RELEASES_URL + '/download/v0.3.0-beta.1/deltaforce-tactical-map-0.3.0-beta.1-webview2-setup.exe',
    releaseUrl: RELEASES_URL + '/tag/v0.3.0-beta.1',
  })
  assert.equal(selectAppUpdate(releases, '0.2.0', 'android').version, '0.3.0-beta.2')
})

test('deferral suppresses the selected version and older releases, not a subsequent release', () => {
  assert.equal(isUpdateDeferred('0.2.2-beta.2', '0.2.2-beta.2'), true)
  assert.equal(isUpdateDeferred('0.2.2-beta.1', '0.2.2-beta.2'), true)
  assert.equal(isUpdateDeferred('0.2.2-beta.10', '0.2.2-beta.2'), false)
  assert.equal(isUpdateDeferred('0.2.2', '0.2.2-beta.2'), false)
  assert.equal(isUpdateDeferred('0.2.2', 'invalid'), false)
})

test('orders beta numbers numerically and the stable release above a same-version beta', () => {
  const betas = ['0.2.1-beta.10', '0.2.1-beta.2', '0.2.1-beta.01']
    .map(tag => release(tag, ['android-debug.apk'], { prerelease: true }))
  assert.equal(selectAppUpdate(betas, '0.2.1-beta.1', 'android').version, '0.2.1-beta.10')
  assert.equal(selectAppUpdate([...betas, release('0.2.1', ['android-debug.apk'])], '0.2.1-beta.1', 'android').version, '0.2.1')
  assert.equal(selectAppUpdate(betas, '0.2.1', 'android'), null)
  assert.equal(selectAppUpdate([release('0.2.1+rebuild', ['android-debug.apk'])], '0.2.1', 'android'), null)
})

test('only links to an uploaded installer matching this platform and tag', () => {
  const incomplete = release('0.3.0', [], {
    assets: [
      installer('0.3.0', 'android-debug.apk', { state: 'new' }),
      installer('0.2.0', 'android-release.apk'),
      installer('0.3.0', 'android.apk', { size: 0 }),
    ],
  })
  const complete = release('0.2.2', ['webview2-setup.exe', 'android-debug.apk', 'android-release.apk'])
  assert.match(selectAppUpdate([incomplete, complete], '0.2.1', 'android').downloadUrl, /android-release\.apk$/)
  assert.match(selectAppUpdate([incomplete, complete], '0.2.1', 'desktop').downloadUrl, /webview2-setup\.exe$/)
  assert.equal(selectAppUpdate([release('0.3.0', ['setup.exe'])], '0.2.1', 'desktop'), null)
})

test('manifest keeps platform versions separate and derives only canonical GitHub links', () => {
  const data = manifest()
  data.platforms.desktop.downloadUrl = 'https://example.invalid/setup.exe'
  assert.deepEqual(selectManifestUpdate(data, '0.2.1', 'desktop'), {
    version: '0.3.0-beta.2', isPreview: true,
    downloadUrl: RELEASES_URL + '/download/v0.3.0-beta.2/deltaforce-tactical-map-0.3.0-beta.2-webview2-setup.exe',
    releaseUrl: RELEASES_URL + '/tag/v0.3.0-beta.2',
  })
  assert.equal(selectManifestUpdate(data, '0.2.1', 'android').version, '0.3.0-beta.1')
  assert.equal(selectManifestUpdate(data, '0.3.0-beta.1', 'android'), null)
  assert.equal(selectManifestUpdate(data, '0.3.0', 'desktop'), null)
  assert.equal(selectManifestUpdate(manifest('0.3.0'), '0.3.0-beta.2', 'desktop').isPreview, false)
})

test('manifest rejects unknown schema, missing platform, and wrong installer names', () => {
  assert.throws(() => selectManifestUpdate({ ...manifest(), schemaVersion: 2 }, '0.2.1', 'desktop'), /Invalid update manifest/)
  const missing = manifest()
  delete missing.platforms.android
  assert.throws(() => selectManifestUpdate(missing, '0.2.1', 'android'), /Invalid update manifest entry: android/)
  for (const name of [installer('0.3.0-beta.1', 'android-debug.apk').name, installer('0.3.0-beta.1', 'webview2-setup.exe').name, '../setup.exe']) {
    const wrong = manifest()
    wrong.platforms.desktop.installer = name
    assert.throws(() => selectManifestUpdate(wrong, '0.2.1', 'desktop'), /Invalid update manifest entry: desktop/)
  }
})

test('native download requires an exact size and a SHA-256 digest from either trusted feed', () => {
  const data = manifest()
  const entry = data.platforms.desktop
  assert.equal(selectManifestUpdate(data, '0.2.1', 'desktop').installer, undefined)
  entry.size = 123
  assert.throws(() => selectManifestUpdate(data, '0.2.1', 'desktop'), /Invalid installer integrity/)
  entry.sha256 = 'A'.repeat(64)
  assert.deepEqual(selectManifestUpdate(data, '0.2.1', 'desktop').installer, { ...entry, sha256: 'a'.repeat(64) })
  for (const size of [0, -1, 123.5, 513 * 1024 * 1024, '123']) {
    entry.size = size
    assert.throws(() => selectManifestUpdate(data, '0.2.1', 'desktop'), /Invalid installer integrity/)
  }
  const version = '0.3.0-beta.2'
  const apiAssets = release(version, ['webview2-setup.exe'])
  assert.equal(selectAppUpdate([apiAssets], '0.2.1', 'desktop').installer, undefined)
  apiAssets.assets[0].digest = 'sha256:' + 'b'.repeat(64)
  assert.deepEqual(selectAppUpdate([apiAssets], '0.2.1', 'desktop').installer, {
    tag: 'v' + version, installer: apiAssets.assets[0].name, size: 123, sha256: 'b'.repeat(64),
  })
  apiAssets.assets[0].digest = 'md5:' + 'b'.repeat(32)
  assert.equal(selectAppUpdate([apiAssets], '0.2.1', 'desktop').installer, undefined)
})

test('checks Pages only when its manifest is valid, even if no newer version exists', async (t) => {
  const calls = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, UPDATES_MANIFEST_URL)
    assert.equal(options.headers.Accept, 'application/json')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-cache')
    return Response.json(manifest())
  })
  assert.equal((await checkAppUpdate('0.2.1', 'desktop', new AbortController().signal)).version, '0.3.0-beta.2')
  assert.equal(await checkAppUpdate('0.3.0-beta.1', 'android', new AbortController().signal), null)
  assert.equal(calls.mock.callCount(), 2)
})

test('falls back to Releases on Pages HTTP, network, or data errors', async (t) => {
  let primary
  const calls = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === UPDATES_MANIFEST_URL) return primary()
    assert.equal(url, RELEASES_API)
    assert.equal(options.headers.Accept, 'application/vnd.github+json')
    assert.equal(options.credentials, 'omit')
    return Response.json([release('0.2.2', ['webview2-setup.exe'])])
  })
  for (const fail of [() => new Response('', { status: 404 }), () => new Response('<html>'),
    () => Response.json({ schemaVersion: 2 }), () => { throw new TypeError('offline') }]) {
    primary = fail
    assert.equal((await checkAppUpdate('0.2.1', 'desktop', new AbortController().signal)).version, '0.2.2')
  }
  assert.deepEqual(calls.mock.calls.map(({ arguments: [url] }) => url), Array(4).fill([UPDATES_MANIFEST_URL, RELEASES_API]).flat())
})

test('gives the API a fresh timeout if the Pages response body stalls', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let beginBody
  const ready = new Promise((resolve) => { beginBody = resolve })
  const calls = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url === UPDATES_MANIFEST_URL) return {
      ok: true,
      json: () => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        beginBody()
      }),
    }
    assert.equal(url, RELEASES_API)
    assert.equal(signal.aborted, false)
    return Response.json([])
  })
  const check = checkAppUpdate('0.2.1', 'desktop', new AbortController().signal)
  await ready
  t.mock.timers.tick(4_000)
  assert.equal(await check, null)
  assert.equal(calls.mock.callCount(), 2)
})

test('propagates cancellation without falling back and reports errors if neither source works', async (t) => {
  const controller = new AbortController()
  const calls = t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    controller.abort()
    throw signal.reason
  })
  await assert.rejects(checkAppUpdate('0.2.1', 'desktop', controller.signal), { name: 'AbortError' })
  assert.equal(calls.mock.callCount(), 1)
  for (const [fallback, expected] of [
    [() => new Response('', { status: 403 }), /HTTP 403/],
    [() => Response.json({ message: 'Unexpected response' }), /Invalid version check data/],
  ]) {
    calls.mock.mockImplementation(async (url) => url === UPDATES_MANIFEST_URL ? new Response('', { status: 503 }) : fallback())
    await assert.rejects(checkAppUpdate('0.2.1', 'desktop', new AbortController().signal), expected)
  }
})
