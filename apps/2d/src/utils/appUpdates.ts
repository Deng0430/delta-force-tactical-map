import type { PlatformKind } from '../platform/types'

const REPOSITORY = 'Deng0430/delta-force-tactical-map'
export const RELEASES_URL = 'https://github.com/' + REPOSITORY + '/releases'
const RELEASES_API = 'https://api.github.com/repos/' + REPOSITORY + '/releases?per_page=30'

export type UpdatePlatform = Exclude<PlatformKind, 'web'>

interface Version {
  core: string[]
  prerelease: string[]
}

function parseVersion(tag: string): Version | null {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(tag)
  if (!match) return null
  const prerelease = match[4]?.split('.') ?? []
  if (prerelease.some((identifier) => /^0\d+$/.test(identifier))) return null
  return { core: match.slice(1, 4), prerelease }
}

function compareNumber(a: string, b: string): number {
  return a.length - b.length || (a === b ? 0 : a > b ? 1 : -1)
}

function compareVersions(a: Version, b: Version): number {
  for (let index = 0; index < a.core.length; index++) {
    const order = compareNumber(a.core[index], b.core[index])
    if (order) return order
  }
  if (!a.prerelease.length || !b.prerelease.length) {
    return Number(!a.prerelease.length) - Number(!b.prerelease.length)
  }
  for (let index = 0; index < Math.min(a.prerelease.length, b.prerelease.length); index++) {
    const left = a.prerelease[index]
    const right = b.prerelease[index]
    if (left === right) continue
    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)
    if (leftNumeric && rightNumeric) return compareNumber(left, right)
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    return left > right ? 1 : -1
  }
  return a.prerelease.length - b.prerelease.length
}

export interface AppUpdate {
  version: string
  isPreview: boolean
  downloadUrl: string
  releaseUrl: string
}

/** A skipped notice is a ceiling, not a permanent opt-out from future updates. */
export function isUpdateDeferred(candidate: string, deferred: string | null): boolean {
  const candidateVersion = parseVersion(candidate)
  const deferredVersion = deferred ? parseVersion(deferred) : null
  return candidateVersion !== null && deferredVersion !== null && compareVersions(candidateVersion, deferredVersion) <= 0
}

function platformInstaller(assets: unknown, platform: UpdatePlatform, version: string): string | undefined {
  if (!Array.isArray(assets)) return
  const suffixes = platform === 'desktop'
    ? ['webview2-setup.exe']
    : ['android-release.apk', 'android.apk', 'android-clean-debug.apk', 'android-debug.apk']
  return suffixes.map((suffix) => 'deltaforce-tactical-map-' + version + '-' + suffix)
    .find((name) => assets.some((asset) => asset?.name === name && asset.state === 'uploaded' && asset.size > 0))
}

export function selectAppUpdate(releases: unknown, currentVersion: string, platform: UpdatePlatform): AppUpdate | null {
  const current = parseVersion(currentVersion)
  if (!current || !Array.isArray(releases)) throw new Error('Invalid version check data')
  let latest: { version: Version; update: AppUpdate } | undefined
  for (const release of releases) {
    if (release?.draft !== false || typeof release.tag_name !== 'string') continue
    const version = parseVersion(release.tag_name)
    if (!version || compareVersions(version, latest?.version ?? current) <= 0) continue
    const label = release.tag_name.replace(/^v/, '')
    const installer = platformInstaller(release.assets, platform, label)
    if (!installer) continue
    // Build canonical URLs rather than opening arbitrary URLs supplied in the response.
    const tag = encodeURIComponent(release.tag_name)
    latest = {
      version,
      update: {
        version: label,
        isPreview: version.prerelease.length > 0 || release.prerelease === true,
        releaseUrl: RELEASES_URL + '/tag/' + tag,
        downloadUrl: RELEASES_URL + '/download/' + tag + '/' + encodeURIComponent(installer),
      },
    }
  }
  return latest?.update ?? null
}

export async function checkAppUpdate(currentVersion: string, platform: UpdatePlatform, signal: AbortSignal): Promise<AppUpdate | null> {
  const response = await fetch(RELEASES_API, {
    headers: { Accept: 'application/vnd.github+json' },
    credentials: 'omit',
    cache: 'no-store',
    signal,
  })
  if (!response.ok) throw new Error('Version check failed: HTTP ' + response.status)
  return selectAppUpdate(await response.json(), currentVersion, platform)
}
