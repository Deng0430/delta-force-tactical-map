/** At most one pending frame, even if controls emit change inside render(). */
export class RenderScheduler {
  private frame = 0
  private disposed = false
  private drawing = false
  private invalidatedDuringDraw = false
  private due = 0
  frameInterval: () => number = () => 0
  constructor(
    private readonly draw: (continuous:boolean) => boolean,
    private readonly enabled: () => boolean,
    private readonly request: (callback: FrameRequestCallback) => number = callback => globalThis.requestAnimationFrame(callback),
    private readonly cancel: (id: number) => void = id => globalThis.cancelAnimationFrame(id),
  ) {}
  readonly invalidate = (): void => {
    if (this.drawing) this.invalidatedDuringDraw = true
    else this.enqueue(false)
  }
  private enqueue(continuous:boolean):void {
    if (this.disposed || this.frame || !this.enabled()) return
    this.frame = this.request(now => {
      this.frame = 0
      if (this.disposed || !this.enabled()) return
      const interval = this.frameInterval()
      if (interval && now < this.due - 1) {
        this.enqueue(continuous)
        return
      }
      // Keep the fractional remainder (e.g. 45 fps on a 60 Hz panel).
      this.due = interval ? (this.due && now < this.due + interval ? this.due : now) + interval : 0
      this.drawing = true
      this.invalidatedDuringDraw = false
      let continues: boolean
      try { continues = this.draw(continuous) }
      finally { this.drawing = false }
      // OrbitControls emits change during draw(). Coalesce that request with
      // the return value so the next frame still counts as continuous work.
      if (continues || this.invalidatedDuringDraw) this.enqueue(continues)
    })
  }
  dispose(): void { this.disposed = true; if (this.frame) this.cancel(this.frame); this.frame = 0 }
}
