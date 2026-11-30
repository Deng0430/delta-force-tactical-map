import type { PlatformKind } from '../platform/types'

const REPOSITORY = 'Deng0430/delta-force-tactical-map'
export const RELEASES_URL = 'https://github.com/' + REPOSITORY + '/releases'
export const UPDATES_MANIFEST_URL = 'https://deng0430.github.io/delta-force-tactical-map/updates.json'
const RELEASES_API = 'https://api.github.com/repos/' + REPOSITORY + '/releases?per_page=30'
const SOURCE_TIMEOUT_MS = 4_000
const MAX_INSTALLER_BYTES = 512 * 1024 * 1024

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
  installer?: UpdateInstaller
}

export interface UpdateInstaller {
  tag: string
  installer: string
  size: number
  sha256: string
}

/** A skipped notice is a ceiling, not a permanent opt-out from future updates. */
export function isUpdateDeferred(candidate: string, deferred: string | null): boolean {
  const candidateVersion = parseVersion(candidate)
  const deferredVersion = deferred ? parseVersion(deferred) : null
  return candidateVersion !== null && deferredVersion !== null && compareVersions(candidateVersion, deferredVersion) <= 0
}

function platformInstallerNames(platform: UpdatePlatform, version: string): string[] {
  const suffixes = platform === 'desktop'
    ? ['webview2-setup.exe']
    : ['android-release.apk', 'android.apk', 'android-clean-debug.apk', 'android-debug.apk']
  return suffixes.map((suffix) => 'deltaforce-tactical-map-' + version + '-' + suffix)
}

function platformInstaller(assets: unknown, platform: UpdatePlatform, version: string) {
  if (!Array.isArray(assets)) return
  return platformInstallerNames(platform, version)
    .map((name) => assets.find((asset: unknown) => isRecord(asset) && asset.name === name
      && asset.state === 'uploaded' && typeof asset.size === 'number' && asset.size > 0))
    .find(isRecord)
}

function releaseVersion(tag: string): string {
  return tag.replace(/^v/, '')
}

function installerIntegrity(tag: string, installer: string, size: unknown, sha256: unknown): UpdateInstaller | undefined {
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > MAX_INSTALLER_BYTES
    || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)) return
  return { tag, installer, size, sha256: sha256.toLowerCase() }
}

function toAppUpdate(tag: string, installer: string, isPreview: boolean, integrity?: UpdateInstaller): AppUpdate {
  // Only link to this repository, regardless of the response source.
  const target = encodeURIComponent(tag)
  return {
    version: releaseVersion(tag),
    isPreview,
    releaseUrl: RELEASES_URL + '/tag/' + target,
    downloadUrl: RELEASES_URL + '/download/' + target + '/' + encodeURIComponent(installer),
    ...(integrity ? { installer: integrity } : {}),
  }
}

interface ManifestEntry {
  tag: string
  installer: string
  version: Version
  integrity?: UpdateInstaller
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseManifestEntry(value: unknown, platform: UpdatePlatform): ManifestEntry {
  if (isRecord(value) && typeof value.tag === 'string' && typeof value.installer === 'string') {
    const version = parseVersion(value.tag)
    if (version && platformInstallerNames(platform, releaseVersion(value.tag)).includes(value.installer)) {
      const integrity = installerIntegrity(value.tag, value.installer, value.size, value.sha256)
      if (!integrity && ('size' in value || 'sha256' in value)) throw new Error('Invalid installer integrity: ' + platform)
      return { tag: value.tag, installer: value.installer, version, integrity }
    }
  }
  throw new Error('Invalid update manifest entry: ' + platform)
}

function parseUpdateManifest(manifest: unknown): Record<UpdatePlatform, ManifestEntry> {
  if (!isRecord(manifest) || manifest.schemaVersion !== 1 || !isRecord(manifest.platforms)) {
    throw new Error('Invalid update manifest')
  }
  return {
    desktop: parseManifestEntry(manifest.platforms.desktop, 'desktop'),
    android: parseManifestEntry(manifest.platforms.android, 'android'),
  }
}

export function selectManifestUpdate(manifest: unknown, currentVersion: string, platform: UpdatePlatform): AppUpdate | null {
  const current = parseVersion(currentVersion)
  if (!current) throw new Error('Invalid installed version')
  const entry = parseUpdateManifest(manifest)[platform]
  if (compareVersions(entry.version, current) <= 0) return null
  return toAppUpdate(entry.tag, entry.installer, entry.version.prerelease.length > 0, entry.integrity)
}

export function selectAppUpdate(releases: unknown, currentVersion: string, platform: UpdatePlatform): AppUpdate | null {
  const current = parseVersion(currentVersion)
  if (!current || !Array.isArray(releases)) throw new Error('Invalid version check data')
  let latest: { version: Version; update: AppUpdate } | undefined
  for (const release of releases) {
    if (release?.draft !== false || typeof release.tag_name !== 'string') continue
    const version = parseVersion(release.tag_name)
    if (!version || compareVersions(version, latest?.version ?? current) <= 0) continue
    const asset = platformInstaller(release.assets, platform, releaseVersion(release.tag_name))
    if (!asset || typeof asset.name !== 'string') continue
    const integrity = typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')
      ? installerIntegrity(release.tag_name, asset.name, asset.size, asset.digest.slice(7)) : undefined
    latest = {
      version,
      update: toAppUpdate(release.tag_name, asset.name, version.prerelease.length > 0 || release.prerelease === true, integrity),
    }
  }
  return latest?.update ?? null
}

async function fetchUpdateData(url: string, accept: string, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  const request = new AbortController()
  const abort = () => request.abort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(() => request.abort(), SOURCE_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      headers: { Accept: accept },
      credentials: 'omit',
      cache: 'no-cache',
      signal: request.signal,
    })
    if (!response.ok) throw new Error('Version check failed: HTTP ' + response.status)
    const data: unknown = await response.json()
    request.signal.throwIfAborted()
    return data
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
}

export async function checkAppUpdate(currentVersion: string, platform: UpdatePlatform, signal: AbortSignal): Promise<AppUpdate | null> {
  if (!parseVersion(currentVersion)) throw new Error('Invalid installed version')
  try {
    const manifest = await fetchUpdateData(UPDATES_MANIFEST_URL, 'application/json', signal)
    signal.throwIfAborted()
    return selectManifestUpdate(manifest, currentVersion, platform)
  } catch {
    signal.throwIfAborted()
  }
  const releases = await fetchUpdateData(RELEASES_API, 'application/vnd.github+json', signal)
  signal.throwIfAborted()
  return selectAppUpdate(releases, currentVersion, platform)
}
