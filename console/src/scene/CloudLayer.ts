import * as THREE from "three";
import type { Scenario, TerrainMetadata } from "../simulation/types";
import {
  cloudFramePair,
  cloudObservationLabel,
  validateCloudData,
  type CloudData,
} from "./CloudData";

const vertexShader = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  uniform sampler2D uFirst;
  uniform sampler2D uSecond;
  uniform vec2 uSize;
  uniform float uBlend;
  uniform float uHeightMax;
  uniform float uRelief;
  varying vec2 vUv;
  varying vec2 vGround;
  varying vec3 vPosition;

  // Clear sky must not pull cloud edges down to sea level. Interpolate heights
  // only among cloudy neighbours, weighted by their retrieved optical depth.
  vec2 cloudHeight(sampler2D image, vec2 uv) {
    vec2 pixel = uv * uSize - 0.5;
    vec2 origin = (floor(pixel) + 0.5) / uSize;
    vec2 f = fract(pixel), texel = 1.0 / uSize;
    vec4 a = texture2D(image, origin);
    vec4 b = texture2D(image, origin + vec2(texel.x, 0));
    vec4 c = texture2D(image, origin + vec2(0, texel.y));
    vec4 d = texture2D(image, origin + texel);
    vec4 weights = vec4((1.0-f.x)*(1.0-f.y), f.x*(1.0-f.y), (1.0-f.x)*f.y, f.x*f.y);
    weights *= vec4(a.r*a.a, b.r*b.a, c.r*c.a, d.r*d.a);
    vec2 decode = vec2(65280.0, 255.0) / 65535.0;
    vec4 heights = vec4(dot(a.gb, decode), dot(b.gb, decode), dot(c.gb, decode), dot(d.gb, decode));
    float total = dot(weights, vec4(1));
    return vec2(dot(heights, weights) / max(total, 0.000001), total);
  }

  void main() {
    vUv = uv;
    vGround = vec2(position.x, -position.z);
    vec2 first = cloudHeight(uFirst, uv), second = cloudHeight(uSecond, uv);
    float weight = mix(first.y, second.y, uBlend);
    float height = mix(first.x*first.y, second.x*second.y, uBlend) / max(weight, 0.000001);
    vec3 top = position;
    top.y = height * uHeightMax * uRelief;
    vPosition = top;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(top, 1.0);
    #include <logdepthbuf_vertex>
  }`;

const fragmentShader = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_fragment>
  uniform sampler2D uFirst;
  uniform sampler2D uSecond;
  uniform float uBlend;
  uniform float uDepthMax;
  uniform float uRadius;
  varying vec2 vUv;
  varying vec2 vGround;
  varying vec3 vPosition;
  void main() {
    #include <logdepthbuf_fragment>
    if (length(vGround) > uRadius) discard;
    vec4 first = texture2D(uFirst, vUv), second = texture2D(uSecond, vUv);
    float valid = uBlend <= 0.0 ? first.a : uBlend >= 1.0 ? second.a : min(first.a, second.a);
    // Unknown retrievals are never interpreted as clear sky or filled with noise.
    if (valid < 0.99) discard;
    float depth = mix(first.r, second.r, uBlend) * uDepthMax;
    // A restrained display transfer keeps thin cloud translucent and preserves
    // contrast through typical retrieved depths, rather than clipping to white.
    float opacity = (1.0 - exp(-depth * 0.55)) * 0.80;
    if (opacity < 0.008) discard;
    vec3 normal = normalize(cross(dFdx(vPosition), dFdy(vPosition)));
    float light = 0.97 + 0.03 * abs(dot(normal, normalize(vec3(-0.4, 1.0, 0.2))));
    float brightness = (0.50 + 0.48 * depth / (depth + 2.0)) * light;
    gl_FragColor = vec4(vec3(brightness), opacity);
  }`;

/** The observed upper cloud surface. Height and opacity come from retrieved
 * satellite fields; no synthetic volumes, texture noise or wind advection. */
export class CloudLayer {
  readonly object = new THREE.Group();
  private material: THREE.ShaderMaterial;
  private mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private empty = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  private data: CloudData | null = null;
  private textures = new Map<number, THREE.Texture>();
  private pending = new Map<number, Promise<void>>();
  private failed = new Set<number>();
  private abort: AbortController | null = null;
  private source: string | undefined;
  private start = NaN;
  private time = 0;
  private visible = false;
  private generation = 0;
  private message = "No satellite cloud observations for this scenario.";

  constructor(
    private terrain: TerrainMetadata,
    radius: number,
    relief: number,
    private onChange: (status: string) => void,
  ) {
    this.empty.needsUpdate = true;
    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uFirst: { value: this.empty },
        uSecond: { value: this.empty },
        uSize: { value: new THREE.Vector2(1, 1) },
        uBlend: { value: 0 },
        uHeightMax: { value: 20000 },
        uRelief: { value: relief },
        uDepthMax: { value: 20 },
        uRadius: { value: radius },
      },
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.object.add(this.mesh);
    this.object.visible = false;
    this.mesh.visible = false;
  }

  private status(message: string) {
    if (this.message === message) return;
    this.message = message;
    this.onChange(message);
  }

  setScenario(scenario: Scenario) {
    this.start = Date.parse(scenario.startTimeUTC);
    const source = scenario.environment?.source?.clouds;
    this.generation++;
    this.abort?.abort();
    this.source = source;
    this.data = null;
    this.releaseTextures();
    this.mesh.visible = false;
    if (
      !source ||
      !source.startsWith(`/terrains/${this.terrain.id}/`) ||
      source.includes("..")
    ) {
      this.status("No satellite cloud observations for this scenario.");
      this.onChange(this.message);
      return;
    }
    const generation = this.generation;
    this.abort = new AbortController();
    this.status("Loading satellite cloud observations…");
    fetch(source, { signal: this.abort.signal })
      .then((r) => {
        if (!r.ok) throw new Error("Cloud pack unavailable");
        return r.json();
      })
      .then((value: CloudData) => {
        if (generation !== this.generation) return;
        const data = validateCloudData(value, this.terrain);
        this.data = data;
        this.mesh.geometry.dispose();
        this.mesh.geometry = new THREE.PlaneGeometry(
          data.widthMeters,
          data.heightMeters,
          Math.min(511, data.width - 1),
          Math.min(511, data.height - 1),
        ).rotateX(-Math.PI / 2);
        const u = this.material.uniforms;
        u.uSize.value.set(data.width, data.height);
        u.uHeightMax.value = data.heightMaxMeters;
        u.uDepthMax.value = data.opticalDepthMax;
        this.update(this.time);
        this.onChange(this.message);
      })
      .catch(() => {
        if (generation === this.generation)
          this.status(
            "Satellite cloud observations unavailable. Reload to retry.",
          );
      });
  }

  show(visible: boolean) {
    if (visible === this.visible) return false;
    this.object.visible = this.visible = visible;
    if (visible) {
      this.onChange(this.message);
      this.update(this.time);
    }
    return true;
  }

  private load(index: number) {
    if (
      this.textures.has(index) ||
      this.pending.has(index) ||
      this.failed.has(index)
    )
      return;
    const generation = this.generation;
    const frame = this.data!.frames[index];
    const url =
      this.source!.slice(0, this.source!.lastIndexOf("/") + 1) + frame.file;
    const pending = new THREE.TextureLoader()
      .loadAsync(url)
      .then((texture) => {
        if (generation !== this.generation) {
          texture.dispose();
          return;
        }
        if (
          texture.image.width !== this.data!.width ||
          texture.image.height !== this.data!.height
        ) {
          texture.dispose();
          throw new Error("Cloud observation dimensions do not match");
        }
        texture.colorSpace = THREE.NoColorSpace;
        texture.minFilter = texture.magFilter = THREE.LinearFilter;
        texture.generateMipmaps = false;
        this.textures.set(index, texture);
      })
      .catch(() => {
        if (generation === this.generation) this.failed.add(index);
      })
      .finally(() => {
        if (generation !== this.generation) return;
        this.pending.delete(index);
        this.update(this.time);
        this.onChange(this.message);
      });
    this.pending.set(index, pending);
  }

  update(time: number) {
    const changed = time !== this.time;
    this.time = time;
    if (!this.visible || !this.data) return false;
    const pair = cloudFramePair(this.data, this.start + time * 1000);
    if (!pair) {
      this.mesh.visible = false;
      this.status("No satellite cloud observations at this simulation time.");
      return changed;
    }
    const { a, b, blend } = pair;
    const second = blend === 0 ? a : b;
    this.load(a);
    this.load(b);
    const firstTexture = this.textures.get(a),
      secondTexture = this.textures.get(second);
    this.mesh.visible = !!firstTexture && !!secondTexture;
    if (this.mesh.visible) {
      const u = this.material.uniforms;
      u.uFirst.value = firstTexture;
      u.uSecond.value = secondTexture;
      u.uBlend.value = blend;
      this.status(cloudObservationLabel(this.data, a, second, blend));
    } else {
      this.status(
        this.failed.has(a) || this.failed.has(second)
          ? "Satellite cloud image unavailable. Reload to retry."
          : "Loading satellite cloud observations…",
      );
    }
    // Keep a small window in GPU memory, including during long replay seeks.
    for (const [index, texture] of this.textures) {
      if (Math.abs(index - a) > 2) {
        texture.dispose();
        this.textures.delete(index);
      }
    }
    return changed;
  }

  private releaseTextures() {
    this.material.uniforms.uFirst.value = this.empty;
    this.material.uniforms.uSecond.value = this.empty;
    for (const texture of this.textures.values()) texture.dispose();
    this.textures.clear();
    this.pending.clear();
    this.failed.clear();
  }

  dispose() {
    this.generation++;
    this.abort?.abort();
    this.releaseTextures();
    this.empty.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
