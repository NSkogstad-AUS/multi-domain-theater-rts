type FrameHost = Pick<
  Window,
  "requestAnimationFrame" | "cancelAnimationFrame" | "document"
>;

// Schedule GPU work only for invalidations or a camera that is still moving.
export class RenderLoop {
  private frame = 0;
  private dirty = false;
  private disposed = false;
  private lastDraw = -Infinity;
  private readonly interval = 1000 / 60;

  constructor(
    private draw: (now: number) => boolean,
    private onIdle: () => void = () => {},
    private host: FrameHost = window,
  ) {
    host.document.addEventListener("visibilitychange", this.visibilityChanged);
  }
  invalidate = () => {
    this.dirty = true;
    if (
      !this.disposed &&
      !this.frame &&
      this.host.document.visibilityState === "visible"
    )
      this.frame = this.host.requestAnimationFrame(this.tick);
  };
  private tick = (now: number) => {
    this.frame = 0;
    if (this.disposed || this.host.document.visibilityState !== "visible")
      return;
    const elapsed = now - this.lastDraw;
    if (elapsed + 0.1 < this.interval) {
      this.invalidate();
      return;
    }
    this.lastDraw = Number.isFinite(elapsed)
      ? this.lastDraw +
        this.interval * Math.max(1, Math.floor((elapsed + 0.1) / this.interval))
      : now;
    this.dirty = false;
    const moving = this.draw(now);
    if (moving || this.dirty) this.invalidate();
    else this.onIdle();
  };
  private visibilityChanged = () => {
    if (this.host.document.visibilityState === "visible") this.invalidate();
    else {
      this.host.cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.onIdle();
    }
  };
  dispose() {
    this.disposed = true;
    this.host.cancelAnimationFrame(this.frame);
    this.host.document.removeEventListener(
      "visibilitychange",
      this.visibilityChanged,
    );
    this.frame = 0;
  }
}
