const assert = require('node:assert/strict')
const test = require('node:test')
const { createConfigLoader } = require('./lib/load-config-module.cjs')
const { selectAppUpdate, isUpdateDeferred, checkAppUpdate, RELEASES_URL } = createConfigLoader()('src/utils/appUpdates.ts')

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

test('checks only the public release API and surfaces HTTP or invalid response errors', async (t) => {
  const controller = new AbortController()
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.github.com/repos/Deng0430/delta-force-tactical-map/releases?per_page=30')
    assert.equal(options.signal, controller.signal)
    assert.equal(options.credentials, 'omit')
    return new Response(JSON.stringify([release('0.2.2', ['webview2-setup.exe'])]))
  })
  assert.equal((await checkAppUpdate('0.2.1', 'desktop', controller.signal)).version, '0.2.2')
  fetchMock.mock.mockImplementation(async () => new Response('', { status: 403 }))
  await assert.rejects(checkAppUpdate('0.2.1', 'desktop', controller.signal), /HTTP 403/)
  fetchMock.mock.mockImplementation(async () => new Response('{"message":"Unexpected response"}'))
  await assert.rejects(checkAppUpdate('0.2.1', 'desktop', controller.signal), /Invalid version check data/)
})
