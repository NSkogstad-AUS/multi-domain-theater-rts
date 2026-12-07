import * as THREE from "three";
import type { HarbourSpec, HarbourState } from "../simulation/types";

export function harbourShape(rings: number[][][]) {
  const shape = new THREE.Shape(
    rings[0].map(([east, north]) => new THREE.Vector2(east, north)),
  );
  for (const ring of rings.slice(1))
    shape.holes.push(
      new THREE.Path(
        ring.map(([east, north]) => new THREE.Vector2(east, north)),
      ),
    );
  return shape;
}
// Shoreline correction mask for the shared ocean shader, plus mapped structures.
// Never add a separately shaded water patch at the extract's rectangular bounds.
export class HarbourLayer {
  readonly group = new THREE.Group();
  readonly texture: THREE.DataTexture;
  readonly maskBounds: THREE.Vector4;
  private berth: THREE.Mesh;
  private materials: THREE.Material[] = [];
  constructor(private spec: HarbourSpec) {
    const [west, south, east, north] = spec.bounds;
    this.maskBounds = new THREE.Vector4(
      west,
      -north,
      east - west,
      north - south,
    );
    const resolution = 1024;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = resolution;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff";
    for (const polygon of spec.water) {
      context.beginPath();
      for (const ring of polygon) {
        ring.forEach(([x, y], i) => {
          const px = ((x - west) / (east - west)) * resolution;
          const py = ((north - y) / (north - south)) * resolution;
          if (i === 0) context.moveTo(px, py);
          else context.lineTo(px, py);
        });
        context.closePath();
      }
      context.fill("evenodd");
    }
    const pixels = context.getImageData(0, 0, resolution, resolution).data;
    const mask = Uint8Array.from(
      { length: resolution * resolution },
      (_, i) => pixels[i * 4],
    );
    this.texture = new THREE.DataTexture(
      mask,
      resolution,
      resolution,
      THREE.RedFormat,
    );
    this.texture.needsUpdate = true;
    this.texture.magFilter = this.texture.minFilter = THREE.NearestFilter;
    const quay = new THREE.MeshStandardMaterial({
      color: "#aaa",
      roughness: 1,
      flatShading: true,
    });
    const coast = new THREE.LineBasicMaterial({
      color: "#ddd",
      transparent: true,
      opacity: 0.8,
    });
    this.materials.push(quay, coast);
    for (const polygon of spec.water) {
      const points: number[] = [];
      for (const ring of polygon)
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i],
            b = ring[(i + 1) % ring.length];
          // The extract's rectangular crop edge is not a real coast.
          if (
            [0, 1].some(
              (axis) =>
                Math.abs(a[axis] - b[axis]) < 0.1 &&
                [spec.bounds[axis], spec.bounds[axis + 2]].some(
                  (bound) => Math.abs(a[axis] - bound) < 1,
                ),
            )
          )
            continue;
          points.push(a[0], 2.5, -a[1], b[0], 2.5, -b[1]);
        }
      const lines = new THREE.BufferGeometry();
      lines.setAttribute(
        "position",
        new THREE.Float32BufferAttribute(points, 3),
      );
      this.group.add(new THREE.LineSegments(lines, coast));
    }
    for (const structure of spec.structures) {
      const geometry = new THREE.ExtrudeGeometry(
        harbourShape(structure.rings),
        { depth: structure.heightMeters, bevelEnabled: false, steps: 1 },
      );
      geometry.rotateX(-Math.PI / 2);
      this.group.add(new THREE.Mesh(geometry, quay));
    }
    const routeMaterial = new THREE.LineDashedMaterial({
      color: "#ddd",
      transparent: true,
      opacity: 0.55,
      dashSize: 35,
      gapSize: 22,
    });
    this.materials.push(routeMaterial);
    const routeGeometry = new THREE.BufferGeometry().setFromPoints(
      spec.inboundRoute.map((p) => new THREE.Vector3(p[0], 2, -p[1])),
    );
    const route = new THREE.Line(routeGeometry, routeMaterial);
    route.computeLineDistances();
    this.group.add(route);
    const berthMaterial = new THREE.MeshBasicMaterial({
      color: "#ddd",
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
    });
    this.materials.push(berthMaterial);
    this.berth = new THREE.Mesh(
      new THREE.RingGeometry(15, 18, 48),
      berthMaterial,
    );
    this.berth.rotation.x = -Math.PI / 2;
    this.berth.position.set(spec.berth.position[0], 3, -spec.berth.position[1]);
    this.group.add(this.berth);
  }
  setState(state?: HarbourState) {
    this.berth.scale.setScalar(state?.stage === "berthed" ? 1.3 : 1);
  }
  dispose() {
    this.group.traverse((object) => (object as THREE.Mesh).geometry?.dispose());
    for (const material of this.materials) material.dispose();
    this.texture.dispose();
    this.group.removeFromParent();
  }
}
