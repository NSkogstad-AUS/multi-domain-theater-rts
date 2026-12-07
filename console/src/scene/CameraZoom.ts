import * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";

export class CameraZoom {
  private goal: number | null = null;
  private anchor: THREE.Vector3 | null = null;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private offset = new THREE.Vector3();
  private view: Window;
  private disposed = false;

  constructor(
    private camera: THREE.PerspectiveCamera,
    private controls: OrbitControls,
    private canvas: HTMLCanvasElement,
    private onManualInput: () => void,
    private surfacePoint: (ray: THREE.Ray) => THREE.Vector3 | null,
    // Labels and markers float above the canvas; scrolling over them still zooms.
    private overlay?: HTMLElement,
  ) {
    this.view = canvas.ownerDocument.defaultView!;
    for (const target of [canvas, overlay])
      target?.addEventListener("wheel", this.wheel, {
        capture: true,
        passive: false,
      });
    this.view.addEventListener("blur", this.cancel);
    canvas.ownerDocument.addEventListener("visibilitychange", this.cancel);
  }

  private request(amount: number, anchor: THREE.Vector3 | null) {
    if (this.disposed || !Number.isFinite(amount) || !amount) return;
    const range = this.camera.position.distanceTo(this.controls.target);
    const proximity = anchor ? this.camera.position.distanceTo(anchor) : range;
    const scale = THREE.MathUtils.clamp(
      Math.log2(Math.max(1, proximity) / 80) / 8,
      0,
      1,
    );
    const strength = 0.065 + scale * 0.1;
    // Reversing scroll should reverse immediately, rather than first paying
    // off a queued zoom goal in the opposite direction.
    if (
      this.goal !== null &&
      Math.sign(Math.log(this.goal / range)) !== Math.sign(amount)
    )
      this.goal = range;
    this.goal = THREE.MathUtils.clamp(
      (this.goal ?? range) * Math.exp(amount * strength),
      this.controls.minDistance,
      this.controls.maxDistance,
    );
    this.anchor = anchor?.clone() ?? null;
    this.onManualInput();
  }

  private wheel = (event: WheelEvent) => {
    if (!this.controls.enabled || !this.controls.enableZoom || !event.deltaY)
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      1 - ((event.clientY - rect.top) / rect.height) * 2,
    );
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const anchor = this.surfacePoint(this.raycaster.ray);
    const pixels =
      event.deltaY *
      (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
    this.request(
      THREE.MathUtils.clamp((pixels / 100) * (event.ctrlKey ? 8 : 1), -4, 4),
      anchor,
    );
  };

  step(direction: "in" | "out") {
    this.request(direction === "in" ? -2.2 : 2.2, null);
  }

  translateAnchor(delta: THREE.Vector3) {
    this.anchor?.add(delta);
  }

  update(seconds: number) {
    if (this.disposed || this.goal === null) return false;
    const dt = THREE.MathUtils.clamp(seconds, 0, 0.05);
    if (!dt) return false;
    const range = Math.max(
      this.camera.position.distanceTo(this.controls.target),
      0.0001,
    );
    const logError = Math.log(this.goal / range);
    const next =
      Math.abs(logError) < 0.0002
        ? this.goal
        : range *
          Math.exp(
            THREE.MathUtils.clamp(
              logError * (1 - Math.exp(-20 * dt)),
              -6 * dt,
              6 * dt,
            ),
          );
    this.offset.copy(this.camera.position).sub(this.controls.target);
    if (this.anchor) {
      // Uniform scaling about the surface anchor preserves its screen position.
      const ratio = next / range;
      this.camera.position
        .sub(this.anchor)
        .multiplyScalar(ratio)
        .add(this.anchor);
      this.controls.target
        .sub(this.anchor)
        .multiplyScalar(ratio)
        .add(this.anchor);
    } else {
      if (!this.offset.lengthSq()) this.offset.set(0, 0, 1);
      this.camera.position
        .copy(this.controls.target)
        .add(this.offset.setLength(next));
    }
    if (next === this.goal) this.cancel();
    return true;
  }

  cancel = () => {
    this.goal = null;
    this.anchor = null;
  };

  dispose() {
    this.disposed = true;
    this.cancel();
    for (const target of [this.canvas, this.overlay])
      target?.removeEventListener("wheel", this.wheel, { capture: true });
    this.view.removeEventListener("blur", this.cancel);
    this.canvas.ownerDocument.removeEventListener(
      "visibilitychange",
      this.cancel,
    );
  }
}
