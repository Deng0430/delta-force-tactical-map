import { readGzip } from './SceneBuffer'

interface ReadJob { url: string; resolve: (buffer: ArrayBuffer) => void; reject: (error: unknown) => void }

/** One scoped decoder for 3D geometry. Transfer the result, never clone it
 * onto the UI thread. On older browsers the same static loader still works. */
export class SceneBufferWorker {
  private worker: Worker | null = null
  private sequence = 0
  private pending = new Map<number, ReadJob>()

  constructor(private readonly signal: AbortSignal) {
    if (typeof Worker === 'undefined' || signal.aborted) return
    try { this.worker = new Worker(new URL('./scene-buffer.worker.ts', import.meta.url), { type: 'module' }) } catch { return }
    this.worker.onmessage = ({ data }: MessageEvent<{ id: number; buffer?: ArrayBuffer; error?: string }>) => {
      const job = this.pending.get(data.id)
      if (!job) return
      this.pending.delete(data.id)
      if (data.buffer) job.resolve(data.buffer)
      else job.reject(new Error(data.error ?? '地图解包失败'))
    }
    this.worker.onerror = event => {
      event.preventDefault()
      this.worker?.terminate(); this.worker = null
      for (const job of this.pending.values()) void readGzip(job.url, signal).then(job.resolve, job.reject)
      this.pending.clear()
    }
    signal.addEventListener('abort', this.dispose, { once: true })
  }

  read = (url: string): Promise<ArrayBuffer> => {
    this.signal.throwIfAborted()
    if (!this.worker) return readGzip(url, this.signal)
    return new Promise((resolve, reject) => {
      const id = ++this.sequence
      this.pending.set(id, { url, resolve, reject })
      this.worker!.postMessage({ id, url })
    })
  }

  dispose = (): void => {
    this.signal.removeEventListener('abort', this.dispose)
    this.worker?.terminate(); this.worker = null
    for (const job of this.pending.values()) job.reject(new DOMException('地图加载已取消', 'AbortError'))
    this.pending.clear()
  }
}
