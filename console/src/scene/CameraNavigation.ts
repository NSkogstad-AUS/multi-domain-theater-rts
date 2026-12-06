import * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";

const MOVEMENT_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE"]);
const WORLD_UP = new THREE.Vector3(0, 1, 0);

function isEditing(target: EventTarget | null) {
  return !!(
    target &&
    "closest" in target &&
    (target as Element).closest(
      'input,textarea,select,[role="textbox"],[contenteditable]:not([contenteditable="false"])',
    )
  );
}

export function configureMapMouse(controls: OrbitControls) {
  controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  controls.mouseButtons.MIDDLE = THREE.MOUSE.PAN;
  controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
  controls.screenSpacePanning = false;
}

export class CameraNavigation {
  private held = new Set<string>();
  private fast = false;
  private disposed = false;
  private view: Window;
  private right = new THREE.Vector3();
  private forward = new THREE.Vector3();
  private delta = new THREE.Vector3();
  private velocity = new THREE.Vector3();
  private desiredVelocity = new THREE.Vector3();

  constructor(
    private camera: THREE.PerspectiveCamera,
    private target: THREE.Vector3,
    private canvas: HTMLCanvasElement,
    private onManualInput: () => void,
  ) {
    this.view = canvas.ownerDocument.defaultView!;
    canvas.tabIndex = 0;
    canvas.addEventListener("pointerdown", this.focusMap);
    this.view.addEventListener("keydown", this.keyDown);
    this.view.addEventListener("keyup", this.keyUp);
    this.view.addEventListener("blur", this.clear);
    canvas.ownerDocument.addEventListener("visibilitychange", this.clear);
    canvas.ownerDocument.addEventListener("focusin", this.focusChanged);
  }

  private focusMap = (event: PointerEvent) => {
    if (event.button === 1) event.preventDefault();
    this.canvas.focus({ preventScroll: true });
  };
  private focusChanged = (event: FocusEvent) => {
    if (isEditing(event.target)) this.clear();
  };
  private keyDown = (event: KeyboardEvent) => {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.isComposing ||
      isEditing(event.target) ||
      isEditing(this.canvas.ownerDocument.activeElement)
    ) {
      this.clear();
      return;
    }
    this.fast = event.shiftKey;
    if (!MOVEMENT_KEYS.has(event.code) || event.defaultPrevented) return;
    event.preventDefault();
    this.held.add(event.code);
    this.onManualInput();
  };
  private keyUp = (event: KeyboardEvent) => {
    this.held.delete(event.code);
    this.fast = event.shiftKey;
  };
  clear = () => {
    this.held.clear();
    this.fast = false;
    this.velocity.set(0, 0, 0);
  };

  update(seconds: number) {
    if (this.disposed || (!this.held.size && !this.velocity.lengthSq()))
      return false;
    if (
      this.canvas.ownerDocument.visibilityState !== "visible" ||
      isEditing(this.canvas.ownerDocument.activeElement)
    ) {
      this.clear();
      return false;
    }
    const axis = (positive: string, negative: string) =>
      Number(this.held.has(positive)) - Number(this.held.has(negative));
    // Camera right remains stable in top-down views, where projecting the view
    // direction onto the ground plane would become singular.
    this.right.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
    this.right.y = 0;
    this.right.normalize();
    this.forward.crossVectors(WORLD_UP, this.right);
    this.desiredVelocity
      .copy(this.forward)
      .multiplyScalar(axis("KeyW", "KeyS"))
      .addScaledVector(this.right, axis("KeyD", "KeyA"));
    this.desiredVelocity.y = axis("KeyE", "KeyQ");
    const speed = THREE.MathUtils.clamp(
      this.camera.position.distanceTo(this.target) * 0.35,
      2,
      Math.max(12000, this.camera.far / 15),
    );
    const dt = THREE.MathUtils.clamp(seconds, 0, 0.05);
    if (!dt) return false;
    this.desiredVelocity
      .normalize()
      .multiplyScalar(speed * (this.fast ? 3 : 1));
    // Exponential velocity easing with its exact displacement integral keeps
    // acceleration, turning and braking consistent across frame rates.
    this.velocity.clampLength(0, speed * 3);
    // Let key release glide: lose 95% of speed over roughly half a second.
    // Explicit clear() on blur, editing or a camera command still stops at once.
    const response = this.desiredVelocity.lengthSq() ? 10 : 5.5;
    const decay = Math.exp(-response * dt);
    this.delta
      .copy(this.velocity)
      .sub(this.desiredVelocity)
      .multiplyScalar((1 - decay) / response)
      .addScaledVector(this.desiredVelocity, dt);
    this.velocity
      .sub(this.desiredVelocity)
      .multiplyScalar(decay)
      .add(this.desiredVelocity);
    if (!this.desiredVelocity.lengthSq() && this.velocity.lengthSq() < 1e-6)
      this.velocity.set(0, 0, 0);
    if (this.delta.lengthSq() < 1e-14) return false;
    this.onManualInput();
    // Translate the pivot and camera together: movement must not accidentally
    // orbit, change zoom distance, or depend on the simulation clock.
    this.camera.position.add(this.delta);
    this.target.add(this.delta);
    return true;
  }

  dispose() {
    this.disposed = true;
    this.clear();
    this.canvas.removeEventListener("pointerdown", this.focusMap);
    this.view.removeEventListener("keydown", this.keyDown);
    this.view.removeEventListener("keyup", this.keyUp);
    this.view.removeEventListener("blur", this.clear);
    this.canvas.ownerDocument.removeEventListener(
      "visibilitychange",
      this.clear,
    );
    this.canvas.ownerDocument.removeEventListener("focusin", this.focusChanged);
  }
}
