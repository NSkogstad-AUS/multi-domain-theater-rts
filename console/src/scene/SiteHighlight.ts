import * as THREE from "three";

type Ring = [number, number][];
export function drapedBoundary(
  ring: Ring,
  height: (east: number, north: number) => number,
  spacing = 100,
) {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = ring[(i + 1) % ring.length];
    const steps = Math.max(
      1,
      Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / spacing),
    );
    for (let j = 0; j < steps; j++) {
      const east = a[0] + ((b[0] - a[0]) * j) / steps,
        north = a[1] + ((b[1] - a[1]) * j) / steps;
      points.push(
        new THREE.Vector3(east, Math.max(0, height(east, north)) + 5, -north),
      );
    }
  }
  return new THREE.BufferGeometry().setFromPoints(points);
}

// Rasterize only the source rings (including holes); drape a regular mesh so
// long, sparse polygon triangles cannot bridge over the underlying landscape.
export function siteHighlight(
  polygons: Ring[][],
  height: (east: number, north: number) => number,
) {
  const group = new THREE.Group();
  const all = polygons.flat(2);
  const west = Math.min(...all.map((p) => p[0])),
    east = Math.max(...all.map((p) => p[0]));
  const south = Math.min(...all.map((p) => p[1])),
    north = Math.max(...all.map((p) => p[1]));
  if (!(east > west && north > south)) return group;
  const canvas = document.createElement("canvas");
  const scale = 1024 / Math.max(east - west, north - south);
  canvas.width = Math.max(1, Math.ceil((east - west) * scale));
  canvas.height = Math.max(1, Math.ceil((north - south) * scale));
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  for (const polygon of polygons) {
    context.beginPath();
    for (const ring of polygon) {
      ring.forEach(([x, y], i) => {
        const px = ((x - west) / (east - west)) * canvas.width,
          py = ((north - y) / (north - south)) * canvas.height;
        if (i) context.lineTo(px, py);
        else context.moveTo(px, py);
      });
      context.closePath();
    }
    context.fill("evenodd");
  }
  const mask = new THREE.CanvasTexture(canvas);
  mask.generateMipmaps = false;
  mask.minFilter = mask.magFilter = THREE.LinearFilter;
  const fillMaterial = new THREE.MeshBasicMaterial({
    color: "#fff",
    alphaMap: mask,
    transparent: true,
    opacity: 0.12,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const geometry = new THREE.PlaneGeometry(
    east - west,
    north - south,
    Math.min(160, Math.ceil((east - west) / 100)),
    Math.min(160, Math.ceil((north - south) / 100)),
  );
  const positions = geometry.attributes.position;
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i) + (east + west) / 2,
      y = positions.getY(i) + (north + south) / 2;
    positions.setXYZ(i, x, y, Math.max(0, height(x, y)) + 4);
  }
  geometry.rotateX(-Math.PI / 2);
  const fill = new THREE.Mesh(geometry, fillMaterial);
  fill.renderOrder = 20;
  group.add(fill);
  const edgeMaterial = new THREE.LineBasicMaterial({
    color: "#ddd",
    opacity: 0.85,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  for (const polygon of polygons)
    for (const ring of polygon) {
      const edge = new THREE.LineLoop(
        drapedBoundary(ring, height),
        edgeMaterial,
      );
      edge.renderOrder = 21;
      group.add(edge);
    }
  group.addEventListener("removed", () => mask.dispose());
  return group;
}
