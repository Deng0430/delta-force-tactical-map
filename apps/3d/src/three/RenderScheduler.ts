/** At most one pending frame, even if controls emit change inside render(). */
export class RenderScheduler {
  private frame = 0
  private disposed = false
  constructor(
    private readonly draw: () => boolean,
    private readonly enabled: () => boolean,
    private readonly request: (callback: FrameRequestCallback) => number = callback => globalThis.requestAnimationFrame(callback),
    private readonly cancel: (id: number) => void = id => globalThis.cancelAnimationFrame(id),
  ) {}
  readonly invalidate = (): void => {
    if (this.disposed || this.frame || !this.enabled()) return
    this.frame = this.request(() => {
      this.frame = 0
      if (this.disposed || !this.enabled()) return
      if (this.draw()) this.invalidate()
    })
  }
  dispose(): void { this.disposed = true; if (this.frame) this.cancel(this.frame); this.frame = 0 }
}
