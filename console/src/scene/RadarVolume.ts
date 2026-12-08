import * as THREE from "three";
import { domeHeight, type RadarFloor } from "./MilSymbol";

const LIFT = 40; // m, keeps the floor off terrain it follows
const FADE = 1500; // m of floor above the ground over which the floor shading fades
const RING = 50000; // m between range rings on the floor
// Shared GLSL: world position from the boundary clip's varyings, and the beam's
// afterglow (1 on the beam, fading over the rest of the turn).
const SWEEP_GLSL = `uniform float uSweep;
uniform float uSweepOn;
uniform vec4 uSphere;
// A macro: the clip's varyings are declared after this block.
#define radarWorld() vec3(vTheaterPosition.x, vTheaterHeight, vTheaterPosition.y)
float radarGlow(vec3 w) {
  if (uSweepOn < 0.5) return 0.0;
  vec2 p = vec2(w.x - uSphere.x, uSphere.z - w.z);
  return exp(-4.0 * mod(atan(p.y, p.x) - uSweep, 6.2831853));
}`;
/** Seconds per antenna revolution: about 6 rpm, typical of surveillance radars. */
export const SWEEP_PERIOD = 10;
/** Beam bearing (counter-clockwise from east) at `seconds`; antennas turn clockwise. */
export const sweepAngle = (seconds: number) =>
  -((seconds / SWEEP_PERIOD) % 1) * 2 * Math.PI;

/**
 * Selected radar's 3D coverage. Targets are seen between a floor (the lowest
 * visible altitude: brightest where the radar sees down to the surface, fading
 * as a ridge or the horizon lifts it) and a dome at the radar's slant range.
 * Where the floor reaches the dome nothing is seen and both stay open. Kept
 * deliberately light so the map stays readable: the dome is a thin wireframe,
 * the floor a faint wash with range rings, and while sweeping a narrow beam
 * turns through it and leaves a soft afterglow on the floor.
 */
export class RadarVolume {
  readonly group = new THREE.Group();
  readonly rotating: boolean;
  private beam: THREE.Mesh;
  private beamPositions: Float32Array;
  private uniforms = {
    uSweep: { value: 0 },
    uSweepOn: { value: 0 },
    /** Antenna (scene x, y, z) and slant range. */
    uSphere: { value: new THREE.Vector4() },
  };
  private roof: number[];

  constructor(
    private east: number,
    private north: number,
    private data: RadarFloor,
    clip: <T extends THREE.Material>(material: T) => T,
    theater = Infinity,
    style: { color?: string; rotating?: boolean; dome?: boolean } = {},
  ) {
    const tint = new THREE.Color(style.color ?? "#e8705e");
    const rgb = style.color ? [tint.r, tint.g, tint.b] : [0.89, 0.32, 0.25];
    const beamRgb = style.color ? rgb : [1, 0.5, 0.42];
    const glowRgb = style.color
      ? rgb.map((c) => Math.min(1, c + 0.2))
      : [1, 0.6, 0.48];
    this.rotating = style.rotating !== false;
    const { bearings, steps, step, floor, surface, antenna } = data,
      range = steps * step,
      cells = bearings * steps,
      // Vertex layout: floor centre, floor cells, dome apex, dome cells.
      v = (b: number, s: number) => 1 + b * steps + s,
      apex = 1 + cells,
      dome = (b: number, s: number) => apex + 1 + b * steps + s,
      positions = new Float32Array((2 + 2 * cells) * 3),
      colors = new Float32Array((2 + 2 * cells) * 4),
      set = (
        i: number,
        e: number,
        y: number,
        n: number,
        rgb: number[],
        a: number,
      ) => {
        positions.set([e, y, -n], i * 3);
        colors.set([...rgb, a], i * 4);
      };
    this.uniforms.uSphere.value.set(east, antenna, -north, range);
    const roof = (this.roof = Array.from({ length: steps }, (_, s) =>
      domeHeight(antenna, (s + 1) * step, range),
    ));
    set(0, east, antenna, north, rgb, 0.25);
    set(apex, east, antenna + range, north, rgb, 0.06);
    for (let b = 0; b < bearings; b++) {
      const a = (b / bearings) * 2 * Math.PI,
        dx = Math.cos(a),
        dy = Math.sin(a);
      for (let s = 0; s < steps; s++) {
        const d = (s + 1) * step,
          i = b * steps + s,
          lift = floor[i] - surface[i],
          e = east + dx * d,
          n = north + dy * d;
        set(
          v(b, s),
          e,
          floor[i] + LIFT,
          n,
          rgb,
          0.015 + 0.09 * Math.exp(-lift / FADE),
        );
        set(dome(b, s), e, Math.max(roof[s], floor[i] + LIFT), n, rgb, 0.06);
      }
    }
    const seen = (b: number, s: number) =>
      style.dome === false || floor[b * steps + s] < roof[s];
    const quads = (at: (b: number, s: number) => number, centre: number) => {
      const index: number[] = [];
      for (let b = 0; b < bearings; b++) {
        const c = (b + 1) % bearings;
        if (seen(b, 0) && seen(c, 0)) index.push(centre, at(b, 0), at(c, 0));
        for (let s = 0; s + 1 < steps; s++)
          if (seen(b, s) && seen(b, s + 1) && seen(c, s) && seen(c, s + 1))
            index.push(
              at(b, s),
              at(b, s + 1),
              at(c, s + 1),
              at(b, s),
              at(c, s + 1),
              at(c, s),
            );
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", position);
      geometry.setAttribute("color", color);
      geometry.setIndex(index);
      return geometry;
    };
    const position = new THREE.BufferAttribute(positions, 3),
      color = new THREE.BufferAttribute(colors, 4),
      floorGeometry = quads(v, 0);
    // Clipped material with the sweep uniforms and `glsl` run after the
    // base colour; distinct `key`s keep the variants in separate programs.
    const radarMaterial = (
      key: string,
      glsl: string,
      options: THREE.MeshBasicMaterialParameters,
    ) => {
      const material = clip(
        new THREE.MeshBasicMaterial({
          transparent: true,
          depthWrite: false,
          ...options,
        }),
      );
      const clipShader = material.onBeforeCompile;
      material.onBeforeCompile = (shader, renderer) => {
        clipShader.call(material, shader, renderer);
        Object.assign(shader.uniforms, this.uniforms);
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", `#include <common>\n${SWEEP_GLSL}`)
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>\n{\n${glsl}\n}`,
          );
      };
      material.customProgramCacheKey = () =>
        `theater-clip-radar-${key}-${tint.getHexString()}-v3`;
      return material;
    };
    const mesh = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      order: number,
    ) => {
      const m = new THREE.Mesh(geometry, material);
      m.renderOrder = order;
      m.frustumCulled = false;
      return m;
    };
    // Floor: shaded by how low the radar sees; the beam's wake lights it up.
    const floorMesh = mesh(
      floorGeometry,
      radarMaterial(
        "floor",
        `float glow = radarGlow(radarWorld());
diffuseColor.a *= 1.0 + 2.5 * glow;
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${glowRgb.map((c) => c.toFixed(4)).join(", ")}), 0.5 * glow);`,
        {
          vertexColors: true,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        },
      ),
      6,
    );
    // Wireframe dome: meridians every 30 degrees from the apex down to the
    // base, rings at 30 and 60 degrees of elevation and the rim, drawn as the
    // geometric dome. It is cut at the theater's edge: a line reaching the edge
    // turns straight down the boundary wall to the ground, and the cut itself
    // is traced along the wall.
    const wire: number[] = [],
      domePoint = (b: number, s: number) => {
        const a = (b / bearings) * 2 * Math.PI,
          d = (s + 1) * step;
        return [east + Math.cos(a) * d, roof[s], -(north + Math.sin(a) * d)];
      },
      inside = (p: number[]) => p[0] * p[0] + p[2] * p[2] <= theater * theater,
      line = (a: number[], b: number[]) => {
        const [ia, ib] = [inside(a), inside(b)];
        if (ia && ib) return void wire.push(...a, ...b);
        if (!ia && !ib) return;
        // Where the segment leaves the circle, then down the wall.
        const [p, q] = ia ? [a, b] : [b, a];
        const dx = q[0] - p[0],
          dz = q[2] - p[2],
          A = dx * dx + dz * dz,
          B = 2 * (p[0] * dx + p[2] * dz),
          C = p[0] * p[0] + p[2] * p[2] - theater * theater,
          t = (-B + Math.sqrt(Math.max(0, B * B - 4 * A * C))) / (2 * A);
        const x = p[0] + t * dx,
          y = p[1] + t * (q[1] - p[1]),
          z = p[2] + t * dz;
        wire.push(...p, x, y, z, x, y, z, x, 0, z);
      };
    for (let b = 0; b < bearings; b += bearings / 12) {
      line([east, antenna + range, -north], domePoint(b, 0));
      for (let s = 0; s + 1 < steps; s++)
        line(domePoint(b, s), domePoint(b, s + 1));
    }
    // The cut: the dome's height along the boundary wall, where in range.
    if (Number.isFinite(theater)) {
      const wall = (k: number) => {
        const a = (k / 720) * 2 * Math.PI,
          x = Math.cos(a) * theater,
          z = Math.sin(a) * theater,
          d = Math.hypot(x - east, -z - north);
        return d < range ? [x, domeHeight(antenna, d, range), z] : null;
      };
      for (let k = 0; k < 720; k++) {
        const a = wall(k),
          b = wall(k + 1);
        if (a && b) wire.push(...a, ...b);
      }
    }
    for (const elevation of [0, 30, 60]) {
      const s = Math.min(
        steps - 1,
        Math.round((range * Math.cos((elevation * Math.PI) / 180)) / step - 1),
      );
      for (let b = 0; b < bearings; b++)
        line(domePoint(b, s), domePoint((b + 1) % bearings, s));
    }
    // Range rings lie on the floor, so they stop where the map does.
    const rings: number[] = [],
      point = (i: number) => positions.slice(i * 3, i * 3 + 3);
    for (let ring = RING; ring < range; ring += RING) {
      const s = Math.round(ring / step) - 1;
      for (let b = 0; b < bearings; b++) {
        const c = (b + 1) % bearings;
        if (seen(b, s) && seen(c, s))
          rings.push(...point(v(b, s)), ...point(v(c, s)));
      }
    }
    const lineMaterial = () =>
      new THREE.LineBasicMaterial({
        color: tint,
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
      });
    const segments = (points: number[], material: THREE.Material) => {
      const l = new THREE.LineSegments(
        new THREE.BufferGeometry().setAttribute(
          "position",
          new THREE.Float32BufferAttribute(points, 3),
        ),
        material,
      );
      l.renderOrder = 7;
      l.frustumCulled = false;
      return l;
    };
    const wireframe = segments(wire, lineMaterial());
    const graticule = segments(rings, clip(lineMaterial()));

    // Beam: a vertical slice from the floor to the dome along one bearing.
    this.beamPositions = new Float32Array(steps * 2 * 3);
    // Brightest low and near the antenna, fading towards the dome and range.
    const beamColors = new Float32Array(steps * 2 * 4);
    for (let s = 0; s < steps; s++) {
      const near = 1 - (0.7 * s) / steps;
      beamColors.set([...beamRgb, 0.16 * near, ...beamRgb, 0.01], s * 8);
    }
    const beamIndex: number[] = [];
    for (let s = 0; s + 1 < steps; s++)
      beamIndex.push(2 * s, 2 * s + 1, 2 * s + 3, 2 * s, 2 * s + 3, 2 * s + 2);
    const beamGeometry = new THREE.BufferGeometry();
    beamGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(this.beamPositions, 3),
    );
    beamGeometry.setAttribute(
      "color",
      new THREE.BufferAttribute(beamColors, 4),
    );
    beamGeometry.setIndex(beamIndex);
    this.beam = new THREE.Mesh(
      beamGeometry,
      clip(
        new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
        }),
      ),
    );
    this.beam.renderOrder = 7;
    this.beam.frustumCulled = false;
    this.beam.visible = false;
    wireframe.visible = style.dome !== false;
    this.group.add(floorMesh, wireframe, graticule, this.beam);
  }

  /** Turn the beam to the bearing at `seconds`; hide it when not sweeping. */
  update(seconds: number, sweeping: boolean) {
    sweeping = sweeping && this.rotating;
    this.uniforms.uSweepOn.value = sweeping ? 1 : 0;
    this.beam.visible = sweeping;
    if (!sweeping) return;
    const angle = sweepAngle(seconds);
    this.uniforms.uSweep.value = angle;
    const { bearings, steps, step, floor } = this.data,
      b =
        ((Math.round((angle / (2 * Math.PI)) * bearings) % bearings) +
          bearings) %
        bearings,
      dx = Math.cos(angle),
      dy = Math.sin(angle);
    for (let s = 0; s < steps; s++) {
      const d = (s + 1) * step,
        e = this.east + dx * d,
        n = -(this.north + dy * d),
        bottom = floor[b * steps + s] + LIFT,
        top = Math.max(bottom, this.roof[s]);
      this.beamPositions.set([e, bottom, n, e, top, n], s * 6);
    }
    this.beam.geometry.attributes.position.needsUpdate = true;
  }
}
