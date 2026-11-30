import { registerPlugin } from '@capacitor/core'
import type { UpdateInstaller, UpdatePlatform } from '../utils/appUpdates'
import { desktopInvoke } from './desktop'

export interface InstallerProgress {
  id: number
  phase: 'downloading' | 'cancelling' | 'cancelled' | 'failed' | 'ready'
  received: number
  total: number
  error?: string | null
}

type OpenOutcome = 'opened' | 'permission_required'
type Job = { id: number }

const android = registerPlugin<{
  start(installer: UpdateInstaller): Promise<Job>
  status(job: Job): Promise<InstallerProgress>
  cancel(job: Job): Promise<void>
  openInstaller(job: Job): Promise<{ outcome: OpenOutcome }>
}>('UpdateInstaller')

export function startInstallerDownload(platform: UpdatePlatform, installer: UpdateInstaller) {
  return platform === 'desktop'
    ? desktopInvoke<number>('update_download_start', { installer })
    : android.start(installer).then(({ id }) => id)
}

export function getInstallerProgress(platform: UpdatePlatform, id: number) {
  return platform === 'desktop'
    ? desktopInvoke<InstallerProgress>('update_download_status', { id })
    : android.status({ id })
}

export function cancelInstallerDownload(platform: UpdatePlatform, id: number) {
  return platform === 'desktop' ? desktopInvoke<void>('update_download_cancel', { id }) : android.cancel({ id })
}

export function openVerifiedInstaller(platform: UpdatePlatform, id: number) {
  return platform === 'desktop'
    ? desktopInvoke<OpenOutcome>('update_download_open', { id })
    : android.openInstaller({ id }).then(({ outcome }) => outcome)
}
