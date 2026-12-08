import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import {
  isoline,
  CONTOUR_STYLES,
  LIGHT_CONTOUR_STYLES,
  CONTOUR_RENDER_ORDER,
  contourBucket,
} from "./ContourStyle";
import { TerrainPyramid } from "./TerrainPyramid";
import { SEA_FLAT_LIGHT, SEA_PALETTE_GLSL } from "./SeaStyle";
import { HarbourLayer } from "./HarbourLayer";
import { SeabedContours } from "./SeabedContours";
import { siteHighlight } from "./SiteHighlight";
import { ReferenceLabels } from "./ReferenceLabels";
import {
  AFFILIATION_NAMES,
  affiliation,
  localityKind,
  siteCategory,
  siteKind,
} from "../simulation/RegionalPlaces";
import {
  installationSymbol,
  radarFloor,
  splitCovered,
  type Envelope,
  type ThreatCatalogue,
  threat,
  unitSymbol,
} from "./MilSymbol";
import { DEFAULT_VIEW } from "../ui/interactions";
import { MapStructures } from "./MapStructures";
import { RadarVolume } from "./RadarVolume";
import { createFriendlyRadarRings } from "./FriendlyRadarRings";
import { RadarRingAnnotations, radarRingInfo } from "./RadarRingAnnotations";
import {
  radarDrawingRange,
  radarPreviewMatches,
  type RadarPreview,
} from "../simulation/RadarVisuals";
import { WeatherGrid, type GridCell } from "./WeatherGrid";
import { WeatherLayer } from "./WeatherLayer";
import { CloudLayer } from "./CloudLayer";
import { CameraNavigation, configureMapMouse } from "./CameraNavigation";
import { CameraZoom } from "./CameraZoom";
import { RenderLoop } from "./RenderLoop";
import {
  roadDetailAtScale,
  destinationArrowPositions,
} from "./RoutePresentation";
import { sampleTerrain, TEAM_COLORS, visibleTo } from "../simulation/types";
import type {
  Asset,
  Missile,
  Domain,
  Position,
  ReferencePlace,
  TerrainData,
  ViewOptions,
  World,
} from "../simulation/types";

// One scene unit is one metre on every axis. Preserve source terrain slopes,
// water depths, and asset altitudes without vertical exaggeration.
export const RELIEF = 1;
type Visual = {
  root: THREE.Group;
  label: HTMLButtonElement;
  text: HTMLElement;
  detail: HTMLElement;
  stem: THREE.Line;
  trail: THREE.Line;
  /** Trail samples written so far (ring of TRAIL_POINTS, newest last). */
  trailCount: number;
  lastTime: number;
  /** Grey line to the ordered destination, and its marker. */
  goal: THREE.LineSegments;
  goalMarker: HTMLElement;
  goalPoint: THREE.Vector3 | null;
};
const markerIcons: Record<Domain, string> = {
  air: '<path d="M2 13 12 3l10 10M5 13v7h14v-7"/>',
  surface: '<path d="M2 11h20l-4 9H6Z M8 11V5h8v6"/>',
  subsurface: '<path d="M2 10h20l-4 9H6Z M8 6h8M12 3v3"/>',
  ground:
    '<rect x="4" y="4" width="16" height="16"/><path d="m7 16 10-8M7 8l10 8"/>',
};

function disposeObject(object: THREE.Object3D) {
  object.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose();
    if (mesh.material)
      for (const m of Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material])
        m.dispose();
  });
  object.removeFromParent();
}
const TRAIL_POINTS = 600;
function line(points: THREE.Vector3[], color: string, opacity = 1) {
  return new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity }),
  );
}

/** Screen-space wide line; WebGL ignores linewidth on plain lines. */
function wideLine(
  points: THREE.Vector3[],
  color: string,
  width: number,
  opacity: number,
  resolution: THREE.Vector2,
) {
  const material = new LineMaterial({
    color,
    linewidth: width,
    transparent: true,
    opacity,
    depthTest: false,
    depthWrite: false,
  });
  material.resolution.copy(resolution);
  return new Line2(
    new LineGeometry().setPositions(points.flatMap((p) => p.toArray())),
    material,
  );
}

export type OrderTarget =
  | { kind: "point"; east: number; north: number }
  | { kind: "place"; index: number }
  | { kind: "asset"; id: string };
/** Viewport coordinates of the click, for an in-view menu. */
export type OrderHandler = (
  target: OrderTarget,
  at: { x: number; y: number },
) => void;
export class TheaterRenderer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(43, 1, 1, 180000);
  private controls: OrbitControls;
  private navigation: CameraNavigation;
  private zoomMotion: CameraZoom;
  private navigationDelta = new THREE.Vector3();
  private terrainMesh!: THREE.Mesh;
  private detailedTerrain?: TerrainPyramid;
  private mapStructures?: MapStructures;
  private harbourLayer?: HarbourLayer;
  private seabedContours?: SeabedContours;
  private emptyHarbourMask = new THREE.DataTexture(
    new Uint8Array(1),
    1,
    1,
    THREE.RedFormat,
  );
  private harbourUniforms = {
    enabled: { value: 0 },
    texture: { value: this.emptyHarbourMask },
    bounds: { value: new THREE.Vector4() },
  };
  private water!: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private grid = new THREE.Group();
  private boundaryRings: THREE.Mesh[] = [];
  private lightMode = false;
  private themeUniform = { value: 0 };
  private depthUniform = { value: 0 };
  private weatherGrid?: WeatherGrid;
  private weatherLayer?: WeatherLayer;
  private clouds?: CloudLayer;
  private raycaster = new THREE.Raycaster();
  private contours = new THREE.Group();
  private routes = new THREE.Group();
  private roadDetail = false;
  /** Ruler and route drafts drawn over everything else. */
  private sketch = new THREE.Group();
  /** Missiles in flight, one dot each in the shooter's colour. */
  private missiles = new THREE.Points(
    new THREE.BufferGeometry(),
    new THREE.PointsMaterial({
      size: 6,
      sizeAttenuation: false,
      vertexColors: true,
      depthTest: false,
      transparent: true,
    }),
  );
  private annotations = new THREE.Group();
  private visuals = new Map<string, Visual>();
  private overlay: HTMLDivElement;
  private placeLabels: HTMLButtonElement[] = [];
  private catalogueLabels?: ReferenceLabels;
  // Mapped facility boundaries (OSM) shown in place of a hovered/selected site label.
  // Per site: polygons, each an outer ring followed by its holes.
  private siteOutlines = new Map<string, [number, number][][][]>();
  private siteHighlight = new THREE.Group();
  private hoveredPlace: number | null = null;
  private focusedPlace: number | null = null;
  private radarRingAnnotations?: RadarRingAnnotations;
  private selectedPlace: number | null = null;
  private placeAnchor: THREE.Vector3 | null = null;
  private selection = new THREE.Group();
  private selectionRing: THREE.Mesh;
  private coverage: THREE.Line;
  private observer: ResizeObserver;
  private renderLoop: RenderLoop;
  private coverageState = "";
  private cameraWasMoving = false;
  private disposed = false;
  private world: World | null = null;
  private selected: string | null = null;
  private follow = false;
  private tween: {
    start: number;
    from: THREE.Vector3;
    to: THREE.Vector3;
    targetFrom: THREE.Vector3;
    targetTo: THREE.Vector3;
  } | null = null;
  private down = { x: 0, y: 0 };
  private lastRun = "";
  private lastScenario = "";
  private lastSequence = -1;
  private routesFor: string | undefined;
  private routesHidden = "";
  private lastFrame = performance.now();
  private frames = 0;
  private statsAt = performance.now();
  // Inscribe the display boundary in the source extent; never stretch terrain
  // or synthesize an outer strip to turn a rectangular heightfield into a disk.
  private get theaterRadius() {
    const m = this.terrain.metadata;
    return Math.min(m.widthMeters, m.heightMeters) / 2;
  }

  private clipToBoundary<T extends THREE.Material>(material: T): T {
    const radius = this.theaterRadius;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTheaterRadius = { value: radius };
      shader.uniforms.uHarbourEnabled = this.harbourUniforms.enabled;
      shader.uniforms.uHarbourWater = this.harbourUniforms.texture;
      shader.uniforms.uHarbourBounds = this.harbourUniforms.bounds;
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying vec2 vTheaterPosition;\nvarying float vTheaterHeight;",
        )
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvTheaterPosition = position.xz;\nvTheaterHeight = position.y;",
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying vec2 vTheaterPosition;\nvarying float vTheaterHeight;\nuniform float uTheaterRadius;\nuniform float uHarbourEnabled;\nuniform sampler2D uHarbourWater;\nuniform vec4 uHarbourBounds;",
        )
        .replace(
          "#include <clipping_planes_fragment>",
          "#include <clipping_planes_fragment>\nif (dot(vTheaterPosition, vTheaterPosition) > uTheaterRadius * uTheaterRadius) discard;\nif (uHarbourEnabled > 0.5 && vTheaterHeight > 0.0) { vec2 uv = (vTheaterPosition - uHarbourBounds.xy) / uHarbourBounds.zw; if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0))) && texture2D(uHarbourWater, uv).r > 0.5) discard; }",
        );
      if (material.userData.terrainRelief) {
        shader.uniforms.uReliefLightMode = this.themeUniform;
        shader.uniforms.uReliefDepthMode = this.depthUniform;
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>\nuniform float uReliefLightMode;\nuniform float uReliefDepthMode;\n${SEA_PALETTE_GLSL}`,
          )
          .replace(
            "#include <tonemapping_fragment>",
            `// Shade from surface orientation rather than lifting the lit
             // material toward white, which loses relief after tone mapping.
             // A low northwest light reveals slopes at true vertical scale.
             vec3 reliefNormal = inverseTransformDirection(normal, viewMatrix);
             float hillshade = max(0., dot(reliefNormal, normalize(vec3(-.8, .45, .4))));
             float elevationTint = smoothstep(0., 3000., max(0., vTheaterHeight));
             float landShade = .24 + .52 * hillshade - .04 * elevationTint;
             gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(landShade), uReliefLightMode);
             #include <tonemapping_fragment>`,
          )
          .replace(
            "#include <colorspace_fragment>",
            `#include <colorspace_fragment>
             // Finish the seabed with the same display palette as the sea
             // surface; tone mapping must not brighten only one of them.
             float seaLight = mix(${SEA_FLAT_LIGHT.toFixed(8)}, hillshade, uReliefDepthMode);
             vec3 seaColor = seaPalette(seaLight, uReliefLightMode);
             gl_FragColor.rgb = mix(seaColor, gl_FragColor.rgb, step(0., vTheaterHeight));`,
          );
      }
      const contour = material.userData.terrainContour;
      if (contour !== undefined) {
        shader.uniforms.uContourLightMode = this.themeUniform;
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            "#include <common>\nuniform float uContourLightMode;",
          )
          .replace(
            "#include <logdepthbuf_fragment>",
            `#include <logdepthbuf_fragment>
             #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
             gl_FragDepth -= .000002 * uContourLightMode;
             #endif`,
          );
        if (contour === 1 || contour === 3) {
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <tonemapping_fragment>",
            `float contourPixel = max(length(dFdx(vTheaterPosition)), length(dFdy(vTheaterPosition)));
             float contourFade = 1. - smoothstep(${contour === 1 ? "180., 650." : "900., 2400."}, contourPixel);
             gl_FragColor.a *= mix(1., contourFade, uContourLightMode);
             #include <tonemapping_fragment>`,
          );
        }
      }
    };
    material.customProgramCacheKey = () =>
      `theater-circular-harbour-clip-v8-${!!material.userData.terrainRelief}-${material.userData.terrainContour ?? "none"}`;
    return material;
  }
  private options: ViewOptions = DEFAULT_VIEW;
  private threats = new THREE.Group();
  private friendlyRadarRings = new THREE.Group();
  private friendlyRadarPlaces?: ReferencePlace[];
  private friendlyRadarSelection?: ReferencePlace;
  private friendlyRadarModel: RadarPreview | null = null;
  private threatPlaces?: ReferencePlace[];
  private threatCatalogue: ThreatCatalogue | null = null;
  private radarVolume: RadarVolume | null = null;
  private radarPreview: RadarPreview | null = null;

  constructor(
    private host: HTMLElement,
    private terrain: TerrainData,
    private onSelect: (id: string | null) => void,
    private onStats: (fps: number) => void,
    private onError: (message: string) => void,
    private onActivate: (id: string) => void,
    private onFollowChange: (following: boolean) => void,
    private onPlaceSelect: (index: number) => void = () => {},
    private onPlaceActivate: (index: number) => void = () => {},
    private onCellSelect: (cell: GridCell) => void = () => {},
    private onCloudStatus: (status: string) => void = () => {},
  ) {
    this.emptyHarbourMask.needsUpdate = true;
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "low-power",
      logarithmicDepthBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    this.renderer.setClearColor("#000000");
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderLoop = new RenderLoop(this.animate, () => {
      if (!this.world?.running) this.onStats(0);
    });
    document.addEventListener("visibilitychange", this.visibilityChanged);
    this.renderer.domElement.setAttribute(
      "aria-label",
      "Interactive 3D terrain. WASD to move, Q and E down and up, Shift to move faster. Left-drag to orbit, middle- or right-drag to pan, scroll to zoom. Select assets using markers or the order of battle.",
    );
    this.host.appendChild(this.renderer.domElement);
    this.overlay = document.createElement("div");
    this.overlay.className = "scene-labels";
    this.host.appendChild(this.overlay);
    this.radarRingAnnotations = new RadarRingAnnotations(
      this.overlay,
      (e, n) => sampleTerrain(this.terrain, e, n),
      (m) => this.clipToBoundary(m),
    );
    this.scene.add(this.radarRingAnnotations.group);
    this.catalogueLabels = new ReferenceLabels((index) =>
      this.makePlaceLabel(this.world!.scenario.labels![index], index),
    );
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;
    this.controls.minDistance = 12;
    this.controls.maxDistance = Math.max(85000, this.theaterRadius * 4);
    this.camera.far = Math.max(180000, this.theaterRadius * 12);
    this.camera.updateProjectionMatrix();
    this.controls.maxPolarAngle = Math.PI * 0.56;
    configureMapMouse(this.controls);
    this.controls.zoomSpeed = 1.2;
    this.controls.panSpeed = 0.7;
    this.controls.addEventListener("start", () => this.beginCameraGesture());
    this.controls.addEventListener("change", () => this.invalidate());
    this.scene.add(new THREE.HemisphereLight("#dddddd", "#151515", 0.75));
    const sun = new THREE.DirectionalLight("#ffffff", 2.2);
    sun.position.set(-18000, 24000, 10000);
    this.scene.add(sun);
    this.scene.add(new THREE.AmbientLight("#bcbcbc", 0.16));
    this.buildTerrain();
    this.buildWater();
    if (terrain.metadata.id === "taiwan-strait") {
      this.seabedContours = new SeabedContours(
        terrain.metadata,
        () => {
          this.detailedTerrain?.setSeabedContours(false);
          this.setOptions(this.options);
        },
        (material) => this.clipToBoundary(material),
        this.overlay,
      );
      this.scene.add(this.seabedContours.group);
    }
    this.mapStructures = new MapStructures(
      this.terrain.metadata,
      () => this.invalidate(),
      (message) => {
        let status =
          this.overlay.querySelector<HTMLDivElement>(".map-detail-status");
        if (!status) {
          status = document.createElement("div");
          status.className = "map-detail-status";
          status.setAttribute("role", "status");
          this.overlay.appendChild(status);
        }
        status.textContent = message
          ? `${message} Toggle city detail off/on to retry.`
          : "";
      },
    );
    this.scene.add(this.mapStructures.group);
    this.scene.add(this.siteHighlight);
    void this.loadSites();
    this.scene.add(
      this.contours,
      this.sketch,
      this.routes,
      this.annotations,
      this.selection,
    );
    this.selectionRing = new THREE.Mesh(
      new THREE.RingGeometry(1, 1.025, 96),
      new THREE.MeshBasicMaterial({
        color: "#d8eae2",
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthTest: false,
      }),
    );
    this.selectionRing.rotation.x = -Math.PI / 2;
    this.selectionRing.renderOrder = 8;
    this.selection.add(this.selectionRing);
    this.coverage = line([], "#6cb79d", 0.38);
    this.scene.add(this.coverage);
    this.threats.visible = false;
    this.scene.add(this.threats);
    this.scene.add(this.friendlyRadarRings);
    this.missiles.renderOrder = 21;
    this.scene.add(this.missiles);
    this.camera.position.set(19000, 23000, 28000);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.resize();
    this.navigation = new CameraNavigation(
      this.camera,
      this.controls.target,
      this.renderer.domElement,
      () => {
        this.updateFollow(false);
        this.tween = null;
        this.invalidate();
      },
    );
    this.zoomMotion = new CameraZoom(
      this.camera,
      this.controls,
      this.renderer.domElement,
      () => this.beginZoomGesture(),
      (ray) => this.zoomSurfacePoint(ray),
      this.overlay,
    );
    this.renderer.domElement.addEventListener("pointerdown", this.pointerDown, {
      capture: true,
    });
    this.renderer.domElement.addEventListener("pointerup", this.pointerUp);
    // Every secondary click raises contextmenu: right button, two-finger tap,
    // and macOS Ctrl-click (which reports button 0). On macOS it fires on
    // press, elsewhere after release: remember it and act on release.
    this.renderer.domElement.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (this.secondary === "released" && this.lastUp)
        this.secondaryClick(this.lastUp);
      else this.secondary = "pressed";
    });
    this.renderer.domElement.addEventListener("pointermove", this.pointerMove);
    this.renderer.domElement.addEventListener("pointerleave", () => {
      this.lastPointer = null;
      this.refreshHover();
    });
    this.renderer.domElement.addEventListener("dblclick", this.doubleClick);
    this.invalidate();
  }

  private invalidate() {
    this.renderLoop?.invalidate();
  }
  private visibilityChanged = () => {
    if (document.visibilityState === "visible" && this.world)
      this.setWorld(this.world);
  };

  private buildTerrain() {
    const m = this.terrain.metadata;
    if (this.terrain.detail) {
      this.detailedTerrain = new TerrainPyramid(
        this.terrain.detail,
        (material) => this.clipToBoundary(material),
        () => this.invalidate(),
      );
      this.scene.add(this.detailedTerrain.group);
    } else {
      const res = 1024,
        columns = res + 1;
      const positions = new Float32Array(columns * columns * 3),
        colors = new Float32Array(positions.length);
      const elevations = new Float32Array(columns * columns);
      const c = new THREE.Color(),
        rock = new THREE.Color("#727272"),
        low = new THREE.Color("#474747"),
        ridge = new THREE.Color("#8a8a8a"),
        deep = new THREE.Color("#242424");
      for (let y = 0; y <= res; y++)
        for (let x = 0; x <= res; x++) {
          const i = y * columns + x,
            east = (x / res - 0.5) * m.widthMeters,
            north = (0.5 - y / res) * m.heightMeters;
          const h = sampleTerrain(this.terrain, east, north);
          elevations[i] = h;
          positions.set([east, h * RELIEF, -north], i * 3);
          const slope =
            Math.hypot(
              sampleTerrain(this.terrain, east + 30, north) - h,
              sampleTerrain(this.terrain, east, north + 30) - h,
            ) / 30;
          if (h < 0)
            c.copy(deep).multiplyScalar(0.7 + Math.max(0, 1 + h / 450) * 0.35);
          else {
            c.copy(low).lerp(rock, Math.min(1, h / 500 + slope * 0.7));
            if (h > 650) c.lerp(ridge, Math.min(0.2, (h - 650) / 1200));
          }
          colors.set([c.r, c.g, c.b], i * 3);
        }
      const indices = new Uint32Array(res * res * 6);
      let k = 0;
      for (let y = 0; y < res; y++)
        for (let x = 0; x < res; x++) {
          const a = y * columns + x,
            b = a + columns,
            c = a + 1,
            d = b + 1;
          if (m.zeroIsNoData && [a, b, c, d].some((i) => elevations[i] === 0))
            continue;
          indices.set([a, b, c, c, b, d], k);
          k += 6;
        }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(positions, 3),
      );
      geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      geometry.setIndex(new THREE.BufferAttribute(indices.subarray(0, k), 1));
      geometry.computeVertexNormals();
      this.terrainMesh = new THREE.Mesh(
        geometry,
        this.clipToBoundary(
          new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: 0.93,
            metalness: 0.04,
            userData: { terrainRelief: true },
          }),
        ),
      );
      this.scene.add(this.terrainMesh);
      // Isoheight lines use the same sampled geometry as the relief, including coast.
      for (const level of m.contourLevels ?? [
        0, 100, 200, 400, 600, 800, -100, -200, -300,
      ]) {
        const points: number[] = [];
        const segments = isoline(
          elevations,
          columns,
          level,
          m.zeroIsNoData
            ? (ids) => ids.some((i) => elevations[i] === 0)
            : undefined,
        );
        for (let i = 0; i < segments.length; i += 2)
          points.push(
            (segments[i] / res - 0.5) * m.widthMeters,
            level * RELIEF + 2,
            (segments[i + 1] / res - 0.5) * m.heightMeters,
          );
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
        const contour = new THREE.LineSegments(
          g,
          this.clipToBoundary(
            new THREE.LineBasicMaterial({
              ...CONTOUR_STYLES[
                contourBucket(level, m.minElevation, m.maxElevation)
              ],
              transparent: true,
              depthWrite: false,
              userData: {
                terrainContour: contourBucket(
                  level,
                  m.minElevation,
                  m.maxElevation,
                ),
              },
            }),
          ),
        );
        contour.renderOrder = CONTOUR_RENDER_ORDER;
        contour.userData.underwater = level < 0;
        contour.userData.coast = level === 0;
        contour.userData.contour = contourBucket(
          level,
          m.minElevation,
          m.maxElevation,
        );
        this.contours.add(contour);
      }
    }
    const radius = this.theaterRadius;
    const gridStep = Math.max(1000, 1000 * Math.round(m.widthMeters / 40000));
    const gridExtent = Math.floor(radius / gridStep) * gridStep;
    for (const major of [false, true]) {
      const points: number[] = [];
      for (
        let coordinate = -gridExtent;
        coordinate <= gridExtent;
        coordinate += gridStep
      ) {
        if (
          Math.abs(coordinate) >= radius ||
          (Math.round(coordinate / gridStep) % 5 === 0) !== major
        )
          continue;
        const edge = Math.sqrt(radius * radius - coordinate * coordinate);
        points.push(
          coordinate,
          5,
          -edge,
          coordinate,
          5,
          edge,
          -edge,
          5,
          coordinate,
          edge,
          5,
          coordinate,
        );
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
      const lines = new THREE.LineSegments(
        g,
        new THREE.LineBasicMaterial({
          color: major ? "#b5b5b5" : "#747474",
          transparent: true,
          opacity: major ? 0.28 : 0.16,
        }),
      );
      lines.renderOrder = 2;
      this.grid.add(lines);
    }
    this.scene.add(this.grid);
    this.weatherGrid = new WeatherGrid(
      this.overlay,
      this.terrain,
      gridStep,
      (material) => this.clipToBoundary(material),
      RELIEF,
    );
    this.grid.add(this.weatherGrid.object);
    this.weatherLayer = new WeatherLayer(
      this.weatherGrid,
      gridStep,
      radius,
      (material) => this.clipToBoundary(material),
    );
    this.scene.add(this.weatherLayer.object);
    this.clouds = new CloudLayer(
      this.terrain.metadata,
      radius,
      RELIEF,
      (status) => {
        this.onCloudStatus(status);
        this.invalidate();
      },
    );
    this.scene.add(this.clouds.object);
    this.weatherGrid.onLoad = () => this.drawWeather(true);
    // Keep the lower rim underneath the actual heightfield, including deeper
    // replacement terrain packs. The 50 m margin is display clearance only.
    const lowestElevation = this.terrain.elevations.reduce(
      (minimum, elevation) => Math.min(minimum, elevation),
      0,
    );
    const bottomY = (lowestElevation - 50) * RELIEF;
    for (const [y, color] of [
      [8, "#dedede"],
      [bottomY, "#74c9a0"],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(
          radius - Math.max(28, radius * 0.0019),
          radius + Math.max(28, radius * 0.0019),
          1024,
        ),
        new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = y;
      this.boundaryRings.push(ring);
      this.scene.add(ring);
    }
  }

  private buildWater() {
    const m = this.terrain.metadata;
    const texture = new THREE.DataTexture(
      this.terrain.elevations,
      m.width,
      m.height,
      THREE.RedFormat,
      THREE.FloatType,
    );
    texture.needsUpdate = true;
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0.96 },
        uLightMode: { value: 0 },
        uHasNoData: { value: m.zeroIsNoData ? 1 : 0 },
        uHeight: { value: texture },
        uSize: { value: new THREE.Vector2(m.widthMeters, m.heightMeters) },
        uHarbourEnabled: this.harbourUniforms.enabled,
        uHarbourWater: this.harbourUniforms.texture,
        uHarbourBounds: this.harbourUniforms.bounds,
      },
      vertexShader: `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec3 vWorld;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorld = world.xyz;
          gl_Position = projectionMatrix * viewMatrix * world;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        ${SEA_PALETTE_GLSL}
        uniform float uOpacity;
        uniform float uLightMode;
        uniform float uHasNoData;
        uniform sampler2D uHeight;
        uniform vec2 uSize;
        uniform float uHarbourEnabled;
        uniform sampler2D uHarbourWater;
        uniform vec4 uHarbourBounds;
        varying vec3 vWorld;
        void main() {
          #include <logdepthbuf_fragment>
          vec2 uv=vec2(vWorld.x/uSize.x+.5,vWorld.z/uSize.y+.5);
          float inside=step(0.,uv.x)*step(uv.x,1.)*step(0.,uv.y)*step(uv.y,1.);
          float elevation=texture2D(uHeight,uv).r;
          float missing=uHasNoData*inside*(1.-step(.00001,abs(elevation)));
          float harbour=0.;
          if (uHarbourEnabled>.5) {
            vec2 portUV=(vWorld.xz-uHarbourBounds.xy)/uHarbourBounds.zw;
            if (all(greaterThanEqual(portUV,vec2(0.))) && all(lessThanEqual(portUV,vec2(1.))))
              harbour=step(.5,texture2D(uHarbourWater,portUV).r);
          }
          // Mapped water corrects the coarse shoreline, but supplies no depth.
          // One continuous ocean surface avoids a differently shaded crop patch.
          missing=max(missing,harbour);
          vec3 shade=seaPalette(${SEA_FLAT_LIGHT.toFixed(8)},uLightMode);
          // Unknown depth gets an opaque cartographic water surface. It is not
          // a flat seabed: the heightfield and movement constraints stay empty.
          float cutaway=1.-step(.5,uOpacity);
          float band=(vWorld.x+vWorld.z)/180.;
          float edge=max(fwidth(band),.002);
          float hatch=1.-smoothstep(edge,edge*2.,abs(fract(band)-.5));
          vec3 unknown=seaPalette(${SEA_FLAT_LIGHT.toFixed(8)},uLightMode);
          unknown+=vec3(mix(.025,-.045,uLightMode)*hatch);
          shade=mix(shade,unknown,missing*cutaway);
          float opacity=mix(uOpacity,1.,harbour);
          opacity=mix(opacity,.98,missing*cutaway);
          gl_FragColor=vec4(shade,opacity);
        }`,
    });
    this.water = new THREE.Mesh(
      new THREE.CircleGeometry(this.theaterRadius, 1024),
      material,
    );
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = 1;
    this.water.renderOrder = 1;
    this.scene.add(this.water);
  }

  private makeVisual(a: Asset): Visual {
    const root = new THREE.Group();
    root.userData.assetId = a.id;
    this.scene.add(root);
    const label = document.createElement("button");
    label.className = `asset-marker team-${a.team}`;
    label.style.setProperty(
      "--team",
      `var(--team-${a.team}, ${TEAM_COLORS[a.team]})`,
    );
    label.innerHTML = `<span class="marker-symbol">${unitSymbol(a.type, a.domain, a.team, markerIcons[a.domain])}</span><span class="marker-copy"><span class="marker-name"></span><span class="marker-detail"></span></span>`;
    const text = label.querySelector(".marker-name") as HTMLElement,
      detail = label.querySelector(".marker-detail") as HTMLElement;
    text.textContent = a.name;
    label.setAttribute("aria-label", `Select ${a.name}`);
    label.title =
      "Click to inspect. Double-click to anchor the camera and orbit this asset.";
    label.addEventListener("click", (e) => {
      e.stopPropagation();
      this.onSelect(a.id);
    });
    label.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      this.onActivate(a.id);
    });
    label.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.selected && this.selected !== a.id && this.orderHandler)
        this.orderHandler(
          { kind: "asset", id: a.id },
          { x: e.clientX, y: e.clientY },
        );
    });
    this.overlay.appendChild(label);
    // Stem and trail buffers are updated in place on every world frame.
    const stem = line(
      [new THREE.Vector3(), new THREE.Vector3()],
      TEAM_COLORS[a.team],
      0.6,
    );
    stem.frustumCulled = false;
    this.scene.add(stem);
    const trail = line([], TEAM_COLORS[a.team], 0.25);
    trail.geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 3), 3),
    );
    trail.geometry.setDrawRange(0, 0);
    trail.frustumCulled = false;
    this.scene.add(trail);
    const goal = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(18), 3),
      ),
      new THREE.LineBasicMaterial({
        color: TEAM_COLORS[a.team],
        transparent: true,
        opacity: 0.9,
        depthTest: false,
        depthWrite: false,
      }),
    );
    goal.renderOrder = 6;
    goal.frustumCulled = false;
    goal.visible = false;
    this.scene.add(goal);
    const goalMarker = document.createElement("div");
    goalMarker.className = "goal-marker";
    goalMarker.style.setProperty(
      "--team",
      `var(--team-${a.team}, ${TEAM_COLORS[a.team]})`,
    );
    goalMarker.style.display = "none";
    goalMarker.innerHTML =
      '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M12 1v5M12 18v5M1 12h5M18 12h5"/></svg>';
    this.overlay.appendChild(goalMarker);
    return {
      root,
      label,
      text,
      detail,
      stem,
      trail,
      trailCount: 0,
      lastTime: -1,
      goal,
      goalMarker,
      goalPoint: null,
    };
  }

  setWorld(world: World) {
    this.world = world;
    this.weatherGrid?.setTime(world.time);
    this.drawWeather();
    this.catalogueLabels?.setPlaces(world.scenario.labels ?? []);
    this.updateFriendlyRadarRings(world.scenario.labels ?? []);
    this.updateThreats(world.scenario.labels ?? []);
    this.invalidate();
    if (document.visibilityState !== "visible") return;
    if (world.run_id !== this.lastRun) {
      this.navigation.clear();
      this.zoomMotion.cancel();
      for (const v of this.visuals.values()) this.removeVisual(v);
      this.visuals.clear();
      this.lastSequence = -1;
      this.lastRun = world.run_id;
      this.placeAnchor = null;
      this.updateFollow(false);
      this.tween = null;
      this.makeAnnotations();
      this.weatherGrid?.setScenario(world.scenario);
      this.clouds?.setScenario(world.scenario);
      this.harbourLayer?.dispose();
      this.harbourLayer = undefined;
      this.harbourUniforms.enabled.value = 0;
      this.harbourUniforms.texture.value = this.emptyHarbourMask;
      if (world.scenario.harbour) {
        this.harbourLayer = new HarbourLayer(world.scenario.harbour);
        this.scene.add(this.harbourLayer.group);
        this.harbourUniforms.enabled.value = 1;
        this.harbourUniforms.texture.value = this.harbourLayer.texture;
        this.harbourUniforms.bounds.value.copy(this.harbourLayer.maskBounds);
      }
      if (this.lastScenario !== world.scenario.id) {
        this.lastScenario = world.scenario.id;
        this.overview(false);
      }
    }
    if (world.seq === this.lastSequence) return;
    this.lastSequence = world.seq;
    this.drawMissiles(world.missiles ?? []);
    const ids = new Set(world.assets.map((a) => a.id));
    for (const [id, v] of this.visuals)
      if (!ids.has(id)) {
        this.removeVisual(v);
        this.visuals.delete(id);
      }
    for (const a of world.assets) {
      let v = this.visuals.get(a.id);
      if (!v) {
        v = this.makeVisual(a);
        this.visuals.set(a.id, v);
      }
      v.root.position.copy(this.toScene(a.position));
      v.root.rotation.y = (-a.heading * Math.PI) / 180;
      const detail = `${a.domain === "subsurface" ? `${Math.abs(a.position[2]).toFixed(0)} m DEPTH` : `${Math.max(0, a.position[2]).toFixed(0)} m`} · ${(a.speed * 1.94384).toFixed(0)} kn`;
      if (v.detail.textContent !== detail) v.detail.textContent = detail;
      const floor =
        a.domain === "air"
          ? Math.max(
              0,
              sampleTerrain(this.terrain, a.position[0], a.position[1]),
            )
          : 0;
      const base = this.toScene([a.position[0], a.position[1], floor]);
      const stem = v.stem.geometry.attributes.position as THREE.BufferAttribute;
      stem.setXYZ(0, base.x, base.y, base.z);
      stem.setXYZ(1, v.root.position.x, v.root.position.y, v.root.position.z);
      stem.needsUpdate = true;
      // Overview arrows point to the destination, or the next patrol stop.
      const end =
        !a.holding && a.route.length && (!a.loop || a.roadPath?.length)
          ? a.route[a.loop ? a.waypoint : a.route.length - 1]
          : null;
      v.goalPoint = end
        ? this.toScene([
            end[0],
            end[1],
            a.domain === "air"
              ? end[2]
              : Math.max(0, sampleTerrain(this.terrain, end[0], end[1])) + 5,
          ])
        : null;
      if (v.goalPoint) {
        const g = v.goal.geometry.attributes.position as THREE.BufferAttribute;
        g.setXYZ(0, v.root.position.x, v.root.position.y, v.root.position.z);
        g.setXYZ(1, v.goalPoint.x, v.goalPoint.y, v.goalPoint.z);
        g.needsUpdate = true;
      }
      if (world.time - v.lastTime >= 1) {
        const trail = v.trail.geometry.attributes
          .position as THREE.BufferAttribute;
        const buffer = trail.array as Float32Array;
        if (v.trailCount === TRAIL_POINTS) buffer.copyWithin(0, 3);
        else v.trailCount++;
        const { x, y, z } = v.root.position;
        trail.setXYZ(v.trailCount - 1, x, y, z);
        trail.needsUpdate = true;
        v.trail.geometry.setDrawRange(0, v.trailCount);
        v.lastTime = world.time;
      }
    }
    this.harbourLayer?.setState(world.harbour);
    // Motion frames keep static_id: routes cannot have changed.
    // Detection changes which routes a side may see, too.
    const hidden =
      this.options.viewSide === "all"
        ? ""
        : world.assets
            .filter((a) => !this.shows(a))
            .map((a) => a.id)
            .join();
    if (
      !world.static_id ||
      world.static_id !== this.routesFor ||
      hidden !== this.routesHidden
    ) {
      this.routesFor = world.static_id;
      this.routesHidden = hidden;
      this.rebuildRoutes();
    }
    this.trimRoadRoutes();
    this.updateSelection();
    this.water.material.uniforms.uTime.value = world.time;
    this.invalidate();
  }

  private rebuildRoutes() {
    while (this.routes.children.length) disposeObject(this.routes.children[0]);
    if (!this.world) return;
    for (const a of this.world.assets) {
      const road = a.domain === "ground" && !!a.roadPath?.length;
      const path = road ? a.roadPath! : a.route;
      if (
        path.length < 2 ||
        (!this.options.routes && a.id !== this.selected) ||
        !this.shows(a)
      )
        continue;
      const p = path.map((p) =>
        this.toScene([
          p[0],
          p[1],
          road
            ? p[2] + 3
            : a.domain === "ground"
              ? sampleTerrain(this.terrain, p[0], p[1]) + 5
              : p[2] + 3,
        ]),
      );
      if (a.loop && !road) p.push(p[0]);
      // Road lines run destination → unit so trimRoadRoutes can drop the
      // driven part by shortening the draw count.
      const drawn = road ? [...p].reverse() : p;
      // A contrasting casing under the team colour keeps the route readable
      // over grey streets and building roofs.
      const selected = a.id === this.selected;
      const resolution = new THREE.Vector2(
        this.host.clientWidth,
        this.host.clientHeight,
      );
      const casing = wideLine(
        drawn,
        this.lightMode ? "#ffffff" : "#000000",
        selected ? 7 : 5,
        selected ? 0.85 : road ? 0.6 : 0.35,
        resolution,
      );
      const route = wideLine(
        drawn,
        TEAM_COLORS[a.team],
        selected ? 3.5 : 2,
        selected ? 1 : road ? 0.85 : 0.45,
        resolution,
      );
      casing.renderOrder = 7;
      route.renderOrder = 8;
      for (const part of [casing, route]) {
        part.userData.road = road;
        part.userData.assetId = a.id;
        part.visible = !road || this.roadDetail;
        this.routes.add(part);
      }
      if (a.id === this.selected)
        for (const point of road
          ? a.route.map((p) =>
              this.toScene([
                p[0],
                p[1],
                Math.max(0, sampleTerrain(this.terrain, p[0], p[1])) + 8,
              ]),
            )
          : p.slice(0, -1)) {
          const marker = new THREE.Mesh(
            new THREE.OctahedronGeometry(35),
            new THREE.MeshBasicMaterial({
              color: TEAM_COLORS[a.team],
              depthTest: !road,
            }),
          );
          marker.renderOrder = 9;
          marker.position.copy(point);
          marker.userData.road = road;
          marker.visible = !road || this.roadDetail;
          this.routes.add(marker);
        }
    }
    this.trimRoadRoutes();
  }
  /** Hide the already-driven part of each road route. */
  private trimRoadRoutes() {
    const assets = new Map(this.world?.assets.map((a) => [a.id, a]));
    for (const line of this.routes.children) {
      if (!(line instanceof Line2) || !line.userData.road) continue;
      const a = assets.get(line.userData.assetId);
      const unit = this.visuals.get(line.userData.assetId)?.root.position;
      if (!a?.roadPath || !unit) continue;
      const n = a.roadPath.length;
      const cursor = Math.min(Math.max(a.roadCursor ?? 1, 1), n - 1);
      const end = line.geometry.attributes
        .instanceEnd as THREE.InterleavedBufferAttribute;
      // Restore moved endpoints when the cursor advances or a patrol wraps.
      line.userData.original ??= end.data.array.slice();
      if (line.userData.cursor !== cursor) {
        end.data.array.set(line.userData.original);
        line.userData.cursor = cursor;
      }
      // Reversed segment k joins roadPath[cursor] to roadPath[cursor - 1];
      // end it at the unit instead and draw nothing beyond it.
      const k = n - 1 - cursor;
      end.setXYZ(k, unit.x, unit.y + 3, unit.z);
      end.data.needsUpdate = true;
      line.geometry.instanceCount = k + 1;
    }
  }
  private makeAnnotations() {
    while (this.annotations.children.length)
      disposeObject(this.annotations.children[0]);
    for (const label of this.placeLabels) label.remove();
    this.placeLabels = [];
    if (!this.world) return;
    for (const feature of this.world.scenario.features ?? []) {
      const points = feature.points.map((p) =>
        this.toScene([p[0], p[1], sampleTerrain(this.terrain, p[0], p[1]) + 3]),
      );
      this.annotations.add(line(points, "#c4b488", 0.4));
    }
    for (const [index, place] of (this.world.scenario.labels ?? []).entries()) {
      if (place.id) continue;
      this.placeLabels.push(this.makePlaceLabel(place, index));
    }
    this.hoveredPlace = null;
    this.focusedPlace = null;
    this.updateSiteHighlight();
  }
  private makePlaceLabel(place: ReferencePlace, index: number) {
    const el = document.createElement("button");
    const site = siteKind(place.kind);
    el.type = "button";
    el.className = `place-label ${site ? "reference-site" : place.kind === "city" ? "geographic-label city-label" : localityKind(place.kind) ? "geographic-label locality-label" : "geographic-label"}`;
    el.title = `${place.name} · Click to inspect · Double-click to anchor`;
    el.setAttribute("aria-label", `Inspect ${place.name}`);
    if (site) {
      const side = affiliation(place);
      el.classList.add(`affiliation-${side}`);
      el.title = `${place.name} · ${AFFILIATION_NAMES[side]} · Click to inspect · Double-click to anchor`;
      const symbol = document.createElement("span");
      symbol.className = "reference-symbol";
      symbol.innerHTML = installationSymbol(place, side);
      el.appendChild(symbol);
    }
    const text = document.createElement("span");
    text.className = "reference-name";
    text.textContent = place.name;
    el.appendChild(text);
    el.addEventListener("pointerdown", (event) => event.stopPropagation());
    el.addEventListener("click", (event) => {
      event.stopPropagation();
      this.onPlaceSelect(index);
    });
    el.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.selected && this.orderHandler)
        this.orderHandler(
          { kind: "place", index },
          { x: event.clientX, y: event.clientY },
        );
    });
    el.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      this.onPlaceActivate(index);
    });
    el.addEventListener("pointerenter", () => {
      this.hoveredPlace = index;
      this.updateSiteHighlight();
    });
    el.addEventListener("pointerleave", () => {
      if (this.hoveredPlace !== index) return;
      this.hoveredPlace = null;
      this.updateSiteHighlight();
    });
    el.addEventListener("focus", () => {
      this.focusedPlace = index;
      this.updateSiteHighlight();
    });
    el.addEventListener("blur", () => {
      if (this.focusedPlace !== index) return;
      this.focusedPlace = null;
      this.updateSiteHighlight();
    });
    this.overlay.appendChild(el);
    return el;
  }

  private async loadSites() {
    try {
      const response = await fetch(
        `/terrains/${this.terrain.metadata.id}/structures/sites.json`,
      );
      if (
        !response.ok ||
        response.headers.get("content-type")?.includes("text/html")
      )
        return; // Packs without mapped facilities keep plain labels.
      const data = await response.json();
      const isRing = (ring: unknown) =>
        Array.isArray(ring) &&
        ring.length >= 3 &&
        ring.every(
          (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite),
        );
      for (const site of Array.isArray(data?.sites) ? data.sites : []) {
        if (typeof site?.name !== "string" || !Array.isArray(site.polygons))
          continue;
        const polygons = site.polygons
          .filter((poly: unknown) => Array.isArray(poly) && isRing(poly[0]))
          .map((poly: unknown[]) => poly.filter(isRing));
        if (polygons.length)
          this.siteOutlines.set(
            typeof site.id === "string" ? site.id : site.name,
            polygons,
          );
      }
      this.updateSiteHighlight();
    } catch {
      // Highlights are optional; labels remain usable without them.
    }
  }
  /** System types and per-site assignments (threats.json); redraws the rings. */
  setThreatCatalogue(catalogue: ThreatCatalogue | null) {
    if (catalogue === this.threatCatalogue) return;
    this.threatCatalogue = catalogue;
    const places = this.threatPlaces;
    this.threatPlaces = undefined;
    if (places) this.updateThreats(places);
  }
  setSelectedPlace(index: number | null) {
    this.selectedPlace = index;
    this.updateSiteHighlight();
    this.updateRadarVolume();
    if (this.world && this.friendlyRadarRings)
      this.updateFriendlyRadarRings(this.world.scenario.labels ?? []);
  }
  setRadarPreview(preview: RadarPreview | null) {
    if (preview === this.radarPreview) return;
    this.radarPreview = preview;
    this.updateRadarVolume();
    if (this.world && this.friendlyRadarRings)
      this.updateFriendlyRadarRings(this.world.scenario.labels ?? []);
  }
  /** Selected radar's range envelope; friendly previews retain source uncertainty. */
  private updateRadarVolume() {
    if (this.radarVolume) disposeObject(this.radarVolume.group);
    this.radarVolume = null;
    const place =
      this.selectedPlace === null
        ? undefined
        : this.world?.scenario.labels?.[this.selectedPlace];
    const ground = (east: number, north: number) =>
      sampleTerrain(this.terrain, east, north);
    const t =
      place?.kind === "military-site" && affiliation(place) === "hostile"
        ? threat(
            place,
            Math.max(
              place.position[2],
              ground(place.position[0], place.position[1]),
            ),
            this.threatCatalogue,
          )
        : null;
    const preview = radarPreviewMatches(place, this.radarPreview)
      ? this.radarPreview
      : null;
    if (place && (t?.kind === "radar" || preview)) {
      const [east, north] = place.position;
      const range = preview
        ? radarDrawingRange(preview, this.theaterRadius)
        : t!.system.range;
      this.radarVolume = new RadarVolume(
        east,
        north,
        radarFloor(
          ground,
          east,
          north,
          360,
          Math.max(1000, Math.ceil(range / 600 / 1000) * 1000),
          range,
        ),
        (material) => this.clipToBoundary(material),
        this.theaterRadius,
        preview
          ? {
              color: TEAM_COLORS.blue,
              rotating: preview.rotating,
              dome: preview.rotating,
            }
          : undefined,
      );
      this.scene.add(this.radarVolume.group);
    }
    this.showRadarRings();
    this.invalidate();
  }
  private updateSiteHighlight() {
    while (this.siteHighlight.children.length)
      disposeObject(this.siteHighlight.children[0]);
    const labels = this.world?.scenario.labels ?? [];
    const active = new Set(
      [this.hoveredPlace, this.selectedPlace].filter(
        (i): i is number => i !== null,
      ),
    );
    // Highlight the footprint while retaining a readable, clickable label.
    this.placeLabels.forEach((el, i) =>
      el.classList.toggle("site-active", active.has(i)),
    );
    this.catalogueLabels?.setActive(this.hoveredPlace, this.selectedPlace);
    this.updateRadarRingEmphasis();
    for (const index of active) {
      const place = labels[index];
      const polygons = this.siteOutlines.get(place?.id ?? place?.name ?? "");
      if (!polygons) continue;
      this.siteHighlight.add(
        siteHighlight(polygons, (east, north) =>
          sampleTerrain(this.terrain, east, north),
        ),
      );
    }
    this.invalidate();
  }

  private toScene(p: Position) {
    return new THREE.Vector3(p[0], p[2] * RELIEF, -p[1]);
  }
  setSelected(id: string | null, clearPlace = false) {
    if (id === this.selected && (!this.placeAnchor || !clearPlace)) return;
    this.placeAnchor = null;
    this.selected = id;
    this.tween = null;
    this.updateFollow(false);
    this.updateSelection();
    this.rebuildRoutes();
    this.invalidate();
  }
  /** Facilities follow their type filter; everything else the names toggle. */
  private placeVisible(p: ReferencePlace) {
    return siteKind(p.kind)
      ? this.options[siteCategory(p.kind)] !== false
      : this.options.placeLabels !== false;
  }
  private updateFriendlyRadarRings(places: ReferencePlace[]) {
    const place =
      this.selectedPlace == null ? undefined : places[this.selectedPlace];
    const model = radarPreviewMatches(place, this.radarPreview)
      ? this.radarPreview
      : null;
    const selected = model ? place : undefined;
    if (
      places === this.friendlyRadarPlaces &&
      selected === this.friendlyRadarSelection &&
      model === this.friendlyRadarModel
    )
      return;
    this.friendlyRadarPlaces = places;
    this.friendlyRadarSelection = selected;
    this.friendlyRadarModel = model;
    while (this.friendlyRadarRings.children.length)
      disposeObject(this.friendlyRadarRings.children[0]);
    const rings = createFriendlyRadarRings(
      places,
      (e, n) => sampleTerrain(this.terrain, e, n),
      (m) => this.clipToBoundary(m),
      selected && model ? { place: selected, model } : undefined,
    );
    if (rings.children.length)
      this.friendlyRadarRings.add(...[...rings.children]);
    this.updateRadarRingEmphasis();
    this.invalidate();
  }
  /** Maximum model-range radar rings and anti-ship missile envelopes. */
  private updateThreats(places: ReferencePlace[]) {
    if (places === this.threatPlaces) return;
    this.threatPlaces = places;
    while (this.threats.children.length)
      disposeObject(this.threats.children[0]);
    this.updateRadarVolume();
    const envelopes = { radar: [] as Envelope[], missile: [] as Envelope[] };
    for (const p of places) {
      if (p.kind !== "military-site" || affiliation(p) !== "hostile") continue;
      const [east, north] = p.position;
      const t = threat(
        p,
        Math.max(p.position[2], sampleTerrain(this.terrain, east, north)),
        this.threatCatalogue,
      );
      if (!t) continue;
      // Radar rings match the dome's outer horizontal extent. Terrain and
      // horizon masking remain in its floor, not in the range boundary.
      const ranges = new Array(t.kind === "radar" ? 180 : 96).fill(
        t.kind === "radar" ? t.system.range : t.range,
      );
      envelopes[t.kind].push({ east, north, ranges });
    }
    // Avoid duplicate catalogue circles; every radar keeps its full boundary.
    // Missile arcs inside another missile ring retain their existing fading.
    const rings = {
      radar: { edge: [] as THREE.Vector3[], covered: [] as THREE.Vector3[] },
      missile: { edge: [] as THREE.Vector3[], covered: [] as THREE.Vector3[] },
    };
    for (const kind of ["radar", "missile"] as const) {
      const kept: Envelope[] = [];
      for (const site of envelopes[kind])
        if (
          !kept.some(
            (o) =>
              Math.hypot(o.east - site.east, o.north - site.north) < 1000 &&
              o.ranges[0] === site.ranges[0],
          )
        )
          kept.push(site);
      for (const group of kept.map((s) => [s])) {
        const outline: number[] = [];
        {
          const { east, north, ranges } = group[0];
          for (let i = 0; i < ranges.length; i++)
            for (const j of [i, (i + 1) % ranges.length]) {
              const a = (j / ranges.length) * Math.PI * 2;
              outline.push(
                east + Math.cos(a) * ranges[j],
                north + Math.sin(a) * ranges[j],
              );
            }
        }
        const split =
          kind === "radar"
            ? { edge: outline, covered: [] }
            : splitCovered(
                outline,
                kept.filter((o) => !group.includes(o)),
              );
        // Keep radar boundaries over land as well as sea, draped over terrain.
        for (const part of ["edge", "covered"] as const)
          for (let i = 0; i + 3 < split[part].length; i += 4) {
            const [e0, n0, e1, n1] = split[part].slice(i, i + 4);
            const height = (e: number, n: number) =>
              kind === "radar"
                ? Math.max(0, sampleTerrain(this.terrain, e, n)) + 25
                : 10;
            rings[kind][part].push(
              new THREE.Vector3(e0, height(e0, n0), -n0),
              new THREE.Vector3(e1, height(e1, n1), -n1),
            );
          }
      }
    }
    const segments = (
      points: THREE.Vector3[],
      material: THREE.LineBasicMaterial,
    ) => {
      const lines = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(points),
        material,
      );
      lines.computeLineDistances();
      lines.renderOrder = 7;
      this.threats.add(lines);
    };
    const style = { color: "#e2523f", transparent: true, depthTest: false };
    const dashed = (opacity: number) =>
      new THREE.LineDashedMaterial({
        ...style,
        opacity,
        dashSize: 3000,
        gapSize: 2500,
      });
    for (const [points, material] of [
      [
        rings.radar.edge,
        new THREE.LineBasicMaterial({ ...style, opacity: 0.32 }),
      ],
      [
        rings.radar.covered,
        new THREE.LineBasicMaterial({ ...style, opacity: 0.07 }),
      ],
      [rings.missile.edge, dashed(0.6)],
      [rings.missile.covered, dashed(0.15)],
    ] as const)
      segments(points, this.clipToBoundary(material));
    this.showRadarRings();
    this.updateRadarRingEmphasis();
    this.invalidate();
  }
  private updateRadarRingEmphasis() {
    if (!this.radarRingAnnotations) return;
    const places = this.world?.scenario.labels ?? [];
    const ground = (e: number, n: number) => sampleTerrain(this.terrain, e, n);
    let info = null;
    for (const index of [
      this.hoveredPlace,
      this.focusedPlace,
      this.selectedPlace,
    ]) {
      if (index == null) continue;
      const candidate = radarRingInfo(
        places[index],
        index,
        ground,
        this.threatCatalogue,
        index === this.selectedPlace ? this.radarPreview : null,
      );
      if (!candidate) continue;
      if (
        candidate.side === "friend"
          ? this.options.friendlyRadarRings === false
          : !this.options.threats
      )
        continue;
      info = candidate;
      break;
    }
    this.radarRingAnnotations.setFocus(info, [
      this.friendlyRadarRings,
      this.threats,
    ]);
  }
  /** A hostile dome replaces its planning context; friendly previews retain it. */
  private showRadarRings() {
    const selected =
      this.selectedPlace === null
        ? undefined
        : this.world?.scenario.labels?.[this.selectedPlace];
    const replaces =
      !!this.radarVolume && !!selected && affiliation(selected) === "hostile";
    for (const ring of this.threats.children) ring.visible = !replaces;
  }
  /** Weather overlay for the current sim time; `force` after a layer or data change. */
  private drawWeather(force = false) {
    const layer = this.weatherLayer,
      clouds = this.clouds;
    if (!layer || !clouds) return;
    if (force) {
      layer.show(null);
      clouds.show(false);
    }
    // Clouds use locally imported satellite observations at the scenario UTC.
    const cloudy = this.options.weather === "cloud";
    const flatChanged = layer.show(cloudy ? null : this.options.weather);
    const changed = clouds.show(cloudy) || flatChanged;
    const time = this.world?.time ?? 0;
    const redrawn = [layer.update(time), clouds.update(time)].some(Boolean);
    if (redrawn || changed) this.invalidate();
  }
  setTheme(theme: "light" | "dark") {
    const light = theme === "light";
    this.lightMode = light;
    this.themeUniform.value = light ? 1 : 0;
    this.renderer.setClearColor(light ? "#e8e8e5" : "#000000");
    this.water.material.uniforms.uLightMode.value = light ? 1 : 0;
    (this.selectionRing.material as THREE.MeshBasicMaterial).color.set(
      light ? "#262626" : "#d8eae2",
    );
    this.detailedTerrain?.setTheme(light);
    this.mapStructures?.setTheme(light);
    this.seabedContours?.setTheme(light);
    const styles = light ? LIGHT_CONTOUR_STYLES : CONTOUR_STYLES;
    for (const child of this.contours.children) {
      const material = (child as THREE.LineSegments)
        .material as THREE.LineBasicMaterial;
      const style = styles[child.userData.contour];
      material.color.set(style.color);
      material.opacity = style.opacity;
    }
    this.boundaryRings.forEach((ring, index) => {
      const material = ring.material as THREE.MeshBasicMaterial;
      ring.visible = !light || index === 0;
      material.color.set(light ? "#92928c" : index ? "#74c9a0" : "#dedede");
      material.opacity = light ? 0.55 : 1;
      material.transparent = light;
      material.needsUpdate = true;
    });
    // Only the two base graticule materials change; weather cells keep their scale.
    for (const [index, child] of this.grid.children.slice(0, 2).entries()) {
      const material = (child as THREE.LineSegments)
        .material as THREE.LineBasicMaterial;
      material.color.set(light ? "#444444" : index ? "#b5b5b5" : "#747474");
      material.opacity = light ? (index ? 0.1 : 0.035) : index ? 0.28 : 0.16;
    }
    if (this.world) this.rebuildRoutes(); // route casing follows the theme
    this.invalidate();
  }

  setOptions(options: ViewOptions) {
    this.options = options;
    if (this.depthUniform) this.depthUniform.value = options.bathymetry ? 1 : 0;
    this.refreshHover();
    this.drawWeather();
    this.threats.visible = options.threats;
    this.friendlyRadarRings.visible = options.friendlyRadarRings !== false;
    this.updateRadarRingEmphasis();
    this.mapStructures?.setVisible(options.structures !== false);
    this.detailedTerrain?.setOptions(options.contours, options.bathymetry);
    this.seabedContours?.setOptions(options.contours, options.bathymetry);
    this.grid.visible = options.grid;
    this.water.material.uniforms.uOpacity.value = options.bathymetry
      ? 0.06
      : 0.96;
    for (const c of this.contours.children)
      c.visible =
        c.userData.coast ||
        (options.contours &&
          !(c.userData.underwater && this.seabedContours?.ready));
    this.rebuildRoutes();
    this.updateSelection();
    this.invalidate();
  }
  /** Domain filter and the chosen side's detection picture. */
  private shows(a: Asset) {
    return (
      this.options.domains[a.domain] && visibleTo(a, this.options.viewSide)
    );
  }
  private updateSelection() {
    const asset = this.world?.assets.find((a) => a.id === this.selected);
    this.selection.visible = !!asset && this.shows(asset);
    this.coverage.visible =
      !!asset && this.options.coverage && this.shows(asset);
    if (!asset) return;
    const p = this.toScene(asset.position);
    this.selection.position.copy(p);
    this.selection.position.y += 2;
    const radius = Math.max(30, this.camera.position.distanceTo(p) * 0.006);
    this.selectionRing.scale.setScalar(radius);
    if (this.options.coverage) {
      const range = this.world!.definitions[asset.type].sensorRange;
      const state = `${asset.id}:${p.x}:${p.z}:${range}`;
      if (state === this.coverageState) return;
      this.coverageState = state;
      const points = Array.from(
        { length: 129 },
        (_, i) =>
          new THREE.Vector3(
            p.x + Math.cos((i / 128) * Math.PI * 2) * range,
            10,
            p.z + Math.sin((i / 128) * Math.PI * 2) * range,
          ),
      );
      const g = new THREE.BufferGeometry().setFromPoints(points);
      this.coverage.geometry.dispose();
      this.coverage.geometry = g;
    }
  }
  private clearCameraMotion() {
    this.navigation.clear();
    this.zoomMotion.cancel();
    this.tween = null;
    // Consume residual orbit/pan damping before starting a new camera command.
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = damping;
  }
  private beginCameraGesture() {
    this.zoomMotion.cancel();
    this.navigation.clear();
    this.tween = null;
    this.synchronizeAnchor();
    this.invalidate();
  }
  private beginZoomGesture() {
    this.tween = null;
    this.synchronizeAnchor();
    this.invalidate();
  }
  private synchronizeAnchor() {
    if (!this.follow) return;
    if (this.placeAnchor) {
      const delta = this.placeAnchor.clone().sub(this.controls.target);
      this.camera.position.add(delta);
      this.controls.target.add(delta);
      return;
    }
    if (!this.selected) return;
    const asset = this.world?.assets.find(
      (asset) => asset.id === this.selected,
    );
    if (!asset) {
      this.updateFollow(false);
      return;
    }
    const delta = this.toScene(asset.position).sub(this.controls.target);
    this.camera.position.add(delta);
    this.controls.target.add(delta);
  }
  focus(id: string) {
    const a = this.world?.assets.find((a) => a.id === id);
    if (!a) return;
    this.setSelected(id);
    this.clearCameraMotion();
    const p = this.toScene(a.position);
    const range = Math.max(
      this.world?.scenario.harbour
        ? 100
        : this.terrain.metadata.sampleSpacingMeters * 12,
      { air: 3000, surface: 2000, subsurface: 1500, ground: 1000 }[a.domain],
    );
    this.updateFollow(true);
    this.tween = {
      start: performance.now(),
      from: this.camera.position.clone(),
      to: p
        .clone()
        .add(new THREE.Vector3(range * 0.7, range * 0.48, range * 0.85)),
      targetFrom: this.controls.target.clone(),
      targetTo: p,
    };
    this.invalidate();
  }
  focusPlace(position: Position) {
    this.setSelected(null, true);
    this.clearCameraMotion();
    const point = this.toScene(position);
    this.placeAnchor = point.clone();
    this.updateFollow(true);
    const range = Math.max(
      this.world?.scenario.harbour ? 700 : 5000,
      this.world?.scenario.harbour
        ? 1500
        : this.terrain.metadata.sampleSpacingMeters * 20,
    );
    this.tween = {
      start: performance.now(),
      from: this.camera.position.clone(),
      to: point
        .clone()
        .add(new THREE.Vector3(range * 0.7, range * 0.6, range * 0.85)),
      targetFrom: this.controls.target.clone(),
      targetTo: point,
    };
    this.invalidate();
  }
  setFollow(value: boolean) {
    if (value && this.selected) this.focus(this.selected);
    else {
      this.updateFollow(false);
      this.tween = null;
    }
  }
  private updateFollow(value: boolean) {
    if (this.follow === value) return;
    this.follow = value;
    this.onFollowChange(value);
    this.invalidate();
  }
  focusMap() {
    this.renderer.domElement.focus({ preventScroll: true });
  }
  isFollowing() {
    return this.follow;
  }
  centerTheater() {
    // A local harbour exercise resets to its port, while regional exercises
    // retain the established terrain-origin overview.
    this.overview(true, !this.world?.scenario.harbour);
  }
  overview(animate = true, centered = false) {
    this.clearCameraMotion();
    this.updateFollow(false);
    const cfg = this.world?.scenario.camera;
    const p = cfg
      ? new THREE.Vector3(...cfg.position)
      : new THREE.Vector3(19000, 23000, 28000);
    const target = cfg ? new THREE.Vector3(...cfg.target) : new THREE.Vector3();
    if (centered) {
      p.sub(target);
      target.set(0, 0, 0);
    }
    if (animate)
      this.tween = {
        start: performance.now(),
        from: this.camera.position.clone(),
        to: p,
        targetFrom: this.controls.target.clone(),
        targetTo: target,
      };
    else {
      this.camera.position.copy(p);
      this.controls.target.copy(target);
      this.controls.update();
    }
    this.invalidate();
  }
  topDown() {
    this.clearCameraMotion();
    this.synchronizeAnchor();
    const target = this.controls.target.clone();
    this.tween = {
      start: performance.now(),
      from: this.camera.position.clone(),
      to: target
        .clone()
        .add(
          new THREE.Vector3(
            0,
            Math.max(3000, this.camera.position.distanceTo(target)),
            1,
          ),
        ),
      targetFrom: target,
      targetTo: target,
    };
    this.invalidate();
  }
  zoom(direction: "in" | "out") {
    this.navigation.clear();
    this.zoomMotion.step(direction);
  }
  private zoomSurfacePoint(ray: THREE.Ray) {
    // While anchored, zoom along the asset pivot instead of shifting it toward
    // terrain beneath the cursor.
    if (this.follow) return null;
    if (Math.abs(ray.direction.y) < 0.001) return null;
    let elevation = this.controls.target.y;
    const point = new THREE.Vector3();
    for (let i = 0; i < 5; i++) {
      const distance = (elevation - ray.origin.y) / ray.direction.y;
      if (distance <= 0 || distance > this.camera.far) return null;
      ray.at(distance, point);
      if (Math.hypot(point.x, point.z) > this.theaterRadius) return null;
      const ground = sampleTerrain(this.terrain, point.x, -point.z);
      const next = this.options.bathymetry ? ground : Math.max(0, ground);
      if (Math.abs(next - elevation) < 0.2) return point;
      elevation = next;
    }
    return point;
  }
  private resize() {
    const w = this.host.clientWidth,
      h = this.host.clientHeight;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.routes.traverse((o) => {
      if (o instanceof Line2) o.material.resolution.set(w, h);
    });
    this.cameraWasMoving = true;
    this.invalidate();
  }
  private project(p: THREE.Vector3) {
    const v = p.clone().project(this.camera);
    // DOM symbols stay on physical pixels in day mode, avoiding a second
    // interpolation of thin SVG strokes at fractional CSS translations.
    const ratio = globalThis.devicePixelRatio || 1;
    const pixel = (value: number) =>
      this.lightMode ? Math.round(value * ratio) / ratio : value;
    return {
      x: pixel((v.x * 0.5 + 0.5) * this.host.clientWidth),
      y: pixel((-0.5 * v.y + 0.5) * this.host.clientHeight),
      visible:
        v.z < 1 && v.z > -1 && Math.abs(v.x) < 1.25 && Math.abs(v.y) < 1.25,
    };
  }
  private animate = (now: number) => {
    if (this.disposed) return false;
    try {
      return this.renderFrame(now);
    } catch (error) {
      this.renderLoop.dispose();
      this.onError(
        `3D rendering stopped: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  };
  private renderFrame(now: number) {
    const dt = (now - this.lastFrame) / 1000;
    this.navigationDelta.copy(this.camera.position);
    const navigating = this.navigation.update(dt);
    this.navigationDelta.subVectors(this.camera.position, this.navigationDelta);
    this.zoomMotion.translateAnchor(this.navigationDelta);
    if (this.tween) {
      if (this.follow && !this.placeAnchor) {
        const asset = this.world?.assets.find(
          (asset) => asset.id === this.selected,
        );
        if (asset) {
          const delta = this.toScene(asset.position).sub(this.tween.targetTo);
          this.tween.targetTo.add(delta);
          this.tween.to.add(delta);
        }
      }
      const t = window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? 1
          : Math.min(1, (now - this.tween.start) / 450),
        ease = t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
      this.camera.position.lerpVectors(this.tween.from, this.tween.to, ease);
      this.controls.target.lerpVectors(
        this.tween.targetFrom,
        this.tween.targetTo,
        ease,
      );
      if (t === 1) this.tween = null;
    }
    const zooming = this.zoomMotion.update(dt);
    const orbiting = this.controls.update();
    if (!this.tween) this.synchronizeAnchor();
    // DOM markers must use the same final camera transform as the 3D draw.
    // WebGLRenderer refreshes these matrices later, after marker projection;
    // waiting for it leaves labels using an earlier orbit/pan/anchor position.
    this.camera.updateMatrixWorld();
    const metresPerPixel =
      (2 *
        this.camera.position.distanceTo(this.controls.target) *
        Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) /
      Math.max(1, this.host.clientHeight);
    this.roadDetail = roadDetailAtScale(metresPerPixel, this.roadDetail);
    for (const route of this.routes.children)
      if (route.userData.road) route.visible = this.roadDetail;
    for (const a of this.world?.assets ?? []) {
      const v = this.visuals.get(a.id);
      if (!v) continue;
      // Vehicles aboard a transport are drawn by the transport.
      const visible = this.shows(a) && a.status !== "embarked";
      v.root.visible = visible;
      const road = a.domain === "ground" && !!a.roadPath?.length;
      v.goal.visible = visible && !!v.goalPoint && !(road && this.roadDetail);
      if (v.goalPoint) {
        const positions = v.goal.geometry.attributes
          .position as THREE.BufferAttribute;
        positions.array.set(
          destinationArrowPositions(
            v.root.position.toArray(),
            v.goalPoint.toArray(),
            metresPerPixel,
          ),
        );
        positions.needsUpdate = true;
      }
      const goal = v.goalPoint && visible ? this.project(v.goalPoint) : null;
      v.goalMarker.style.display = goal?.visible ? "" : "none";
      if (goal?.visible)
        v.goalMarker.style.transform = `translate(${goal.x}px,${goal.y}px)`;
      v.goalMarker.classList.toggle("selected", a.id === this.selected);
      v.stem.visible = visible;
      v.trail.visible = visible;
      const screen = this.project(v.root.position);
      v.label.style.display = visible && screen.visible ? "" : "none";
      v.label.style.transform = `translate(${screen.x}px,${screen.y}px)`;
      v.label.classList.toggle("selected", a.id === this.selected);
      v.label.classList.toggle("symbol-only", !this.options.labels);
    }
    const occupied: { x: number; y: number; width: number; height: number }[] =
      [];
    for (let i = 0; i < this.placeLabels.length; i++) {
      const p = this.world!.scenario.labels![i];
      const screen = this.project(this.toScene(p.position));
      const el = this.placeLabels[i];
      el.style.display =
        this.placeVisible(p) &&
        screen.visible &&
        (!!p.kind ||
          this.camera.position.distanceTo(this.controls.target) > 1000)
          ? ""
          : "none";
      el.style.transform = `translate(${screen.x}px,${screen.y}px)`;
      el.classList.toggle(
        "symbol-only",
        this.camera.position.distanceTo(this.controls.target) > 160000,
      );
      if (el.style.display !== "none")
        occupied.push({
          x: screen.x,
          y: screen.y,
          width: Math.min(200, 24 + p.name.length * 7.5),
          height: 26,
        });
    }
    this.catalogueLabels?.update(
      this.camera,
      (p) => this.project(p),
      this.host.clientWidth,
      this.host.clientHeight,
      now,
      (p) => this.placeVisible(p),
      this.hoveredPlace,
      this.selectedPlace,
      occupied,
    );
    this.radarRingAnnotations?.update(
      (p) => this.project(p),
      this.host.clientWidth,
      this.host.clientHeight,
      this.theaterRadius,
    );
    this.updateSelection();
    const moving = navigating || zooming || orbiting || !!this.tween;
    this.detailedTerrain?.update(
      this.camera,
      this.host.clientHeight,
      now,
      this.cameraWasMoving && !moving,
    );
    this.mapStructures?.update(
      this.camera,
      this.host.clientHeight,
      now,
      this.cameraWasMoving && !moving,
    );
    this.seabedContours?.update(
      this.camera,
      this.controls.target,
      this.host.clientHeight,
    );
    this.cameraWasMoving = moving;
    // A selected radar's sweep keeps the loop drawing; `moving` stays camera-only.
    const sweeping =
      !!this.radarVolume &&
      this.radarVolume.rotating &&
      this.options.radarSweep !== false &&
      document.visibilityState === "visible";
    this.radarVolume?.update(now / 1000, sweeping);
    this.renderer.render(this.scene, this.camera);
    this.frames++;
    if (now - this.statsAt > 1000) {
      this.onStats(Math.round((this.frames * 1000) / (now - this.statsAt)));
      this.frames = 0;
      this.statsAt = now;
    }
    this.lastFrame = now;
    return moving || sweeping;
  }
  private pointerDown = (e: PointerEvent) => {
    this.beginPointerGesture(e);
    this.startWaypointDrag(e);
  };
  private secondary: "none" | "pressed" | "released" = "none";
  private lastUp: PointerEvent | null = null;
  private beginPointerGesture(e: PointerEvent) {
    this.down = { x: e.clientX, y: e.clientY };
    this.secondary = "none";
    // Orbit and zoom retain the asset pivot; deliberate panning releases it.
    if (
      e.button === 1 ||
      e.button === 2 ||
      (e.button === 0 && (e.shiftKey || e.ctrlKey || e.metaKey))
    )
      this.updateFollow(false);
  }
  private pick(e: MouseEvent) {
    const bounds = this.renderer.domElement.getBoundingClientRect();
    const x = e.clientX - bounds.left,
      y = e.clientY - bounds.top;
    let nearest = 18,
      id: string | undefined;
    for (const [key, visual] of this.visuals) {
      if (!visual.root.visible) continue;
      const p = this.project(visual.root.position);
      if (!p.visible) continue;
      const distance = Math.hypot(p.x - x, p.y - y);
      if (distance < nearest) {
        nearest = distance;
        id = key;
      }
    }
    return id;
  }
  private pointerRay(e: MouseEvent) {
    const b = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(
      new THREE.Vector2(
        ((e.clientX - b.left) / b.width) * 2 - 1,
        -((e.clientY - b.top) / b.height) * 2 + 1,
      ),
      this.camera,
    );
    return this.raycaster.ray;
  }
  /** Map-grid square under the pointer, when the grid is shown. */
  private cellKey(e: MouseEvent) {
    if (!this.weatherGrid || !this.options.grid) return null;
    return this.weatherGrid.keyAt(this.pointerRay(e), this.theaterRadius);
  }
  /** Right-click with an asset selected: an order at a point, place or asset. */
  private orderHandler: OrderHandler | null = null;
  setOrderHandler(handler: OrderHandler | null) {
    this.orderHandler = handler;
  }
  /** Armed by a move order: the next left click on the map gives [east, north]. */
  private moveTarget: ((east: number, north: number) => void) | null = null;
  setMoveTarget(pick: ((east: number, north: number) => void) | null) {
    this.moveTarget = pick;
    this.renderer.domElement.style.cursor = pick ? "crosshair" : "";
  }
  // Grid-square hover highlight, not while dragging or over an asset marker;
  // its weather tooltip only while square inspection is switched on.
  private lastPointer: PointerEvent | null = null;
  private refreshHover() {
    const e = this.lastPointer;
    if (!this.weatherGrid) return;
    const key = e && !e.buttons && !this.pick(e) ? this.cellKey(e) : null;
    const b = this.renderer.domElement.getBoundingClientRect();
    if (
      this.weatherGrid.hover(
        key,
        (e?.clientX ?? 0) - b.left,
        (e?.clientY ?? 0) - b.top,
        this.options.gridInspect,
      )
    )
      this.invalidate();
  }
  private pointerMove = (e: PointerEvent) => {
    this.lastPointer = e;
    if (this.dragging) return this.moveWaypoint(e);
    this.refreshHover();
    if (this.hoverPoint) {
      const p = this.surfacePoint(e);
      if (p) this.hoverPoint(p[0], p[1]);
    }
  };
  // Left click selects an asset, else a grid square; right click clears.
  private pointerUp = (e: PointerEvent) => {
    if (this.dragging) return this.dropWaypoint(e);
    const pressed = this.secondary === "pressed";
    this.secondary = "none";
    if (Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 5)
      return;
    if (pressed) return this.secondaryClick(e);
    // Right button with contextmenu still to come (Windows, Linux).
    if (e.button === 2) {
      this.secondary = "released";
      this.lastUp = e;
      return;
    }
    if (e.button !== 0) return;
    if (this.moveTarget) {
      const p = this.weatherGrid?.pointAt(
        this.pointerRay(e),
        this.theaterRadius,
      );
      if (!p) return;
      const pick = this.moveTarget;
      this.setMoveTarget(null);
      return pick(p.x, -p.z);
    }
    const id = this.pick(e);
    const key = id ? null : this.cellKey(e);
    if (key) this.onCellSelect(this.weatherGrid!.cell(key));
    else this.onSelect(id ?? null);
  };
  /** Right-click: an order for the selected asset, else clear the selection. */
  private secondaryClick(e: MouseEvent) {
    this.secondary = "none";
    if (this.moveTarget) return this.setMoveTarget(null);
    // The handler is set only while a unit or a task group is selected.
    if (!this.orderHandler) return this.onSelect(null);
    const at = { x: e.clientX, y: e.clientY };
    const id = this.pick(e);
    if (id && id !== this.selected)
      return this.orderHandler({ kind: "asset", id }, at);
    const p = this.weatherGrid?.pointAt(this.pointerRay(e), this.theaterRadius);
    if (p) this.orderHandler({ kind: "point", east: p.x, north: -p.z }, at);
  }
  /** [east, north] of the terrain or sea under the pointer. */
  private surfacePoint(e: MouseEvent): [number, number] | null {
    const p = this.weatherGrid?.pointAt(this.pointerRay(e), this.theaterRadius);
    return p ? [p.x, -p.z] : null;
  }
  /** Called with the map point under the pointer while set (ruler, drafts). */
  private hoverPoint: ((east: number, north: number) => void) | null = null;
  setHoverPoint(pick: ((east: number, north: number) => void) | null) {
    this.hoverPoint = pick;
  }
  /**
   * A polyline draped just above the terrain or sea, with dots at the given
   * points; drawn over everything. Null clears it.
   */
  private drawMissiles(missiles: Missile[]) {
    const color = new THREE.Color();
    const positions: number[] = [],
      colors: number[] = [];
    for (const m of missiles) {
      positions.push(...this.toScene(m.position).toArray());
      color.set(TEAM_COLORS[m.team] ?? "#ffffff");
      colors.push(color.r, color.g, color.b);
    }
    const g = this.missiles.geometry;
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    g.computeBoundingSphere();
  }
  setSketch(
    points: [number, number][] | null,
    color = "#ffffff",
    dots = points?.length ?? 0,
  ) {
    while (this.sketch.children.length) disposeObject(this.sketch.children[0]);
    if (points?.length) {
      const lift = (e: number, n: number) =>
        this.toScene([
          e,
          n,
          Math.max(0, sampleTerrain(this.terrain, e, n)) + 60,
        ]);
      // Sample long legs so the line follows the ground between points.
      const path: THREE.Vector3[] = [];
      points.forEach(([e, n], i) => {
        const prev = points[i - 1];
        const steps = prev
          ? Math.min(64, Math.ceil(Math.hypot(e - prev[0], n - prev[1]) / 2000))
          : 1;
        for (let k = prev ? 1 : 0; k <= steps; k++) {
          const f = prev ? k / steps : 1;
          path.push(
            lift(
              prev ? prev[0] + (e - prev[0]) * f : e,
              prev ? prev[1] + (n - prev[1]) * f : n,
            ),
          );
        }
      });
      const overlay = { transparent: true, depthTest: false, color };
      const route = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(path),
        new THREE.LineBasicMaterial({ ...overlay, opacity: 0.95 }),
      );
      const marks = new THREE.Points(
        new THREE.BufferGeometry().setFromPoints(
          points.slice(0, dots).map(([e, n]) => lift(e, n)),
        ),
        new THREE.PointsMaterial({
          ...overlay,
          size: 8,
          sizeAttenuation: false,
        }),
      );
      route.renderOrder = marks.renderOrder = 20;
      this.sketch.add(route, marks);
    }
    this.invalidate();
  }
  /** While set, the selected unit's waypoints can be dragged on the map. */
  private waypointDrag:
    ((index: number, east: number, north: number) => void) | null = null;
  private dragging: { index: number; route: [number, number][] } | null = null;
  setWaypointDrag(
    drop: ((index: number, east: number, north: number) => void) | null,
  ) {
    this.waypointDrag = drop;
  }
  private startWaypointDrag(e: PointerEvent) {
    const a = this.world?.assets.find((x) => x.id === this.selected);
    if (
      !this.waypointDrag ||
      !a?.route.length ||
      e.button !== 0 ||
      e.shiftKey ||
      e.ctrlKey ||
      e.metaKey ||
      !this.shows(a)
    )
      return;
    const b = this.renderer.domElement.getBoundingClientRect();
    let best = 12,
      index = -1;
    a.route.forEach((p, i) => {
      const s = this.project(
        this.toScene([
          p[0],
          p[1],
          a.domain === "ground"
            ? sampleTerrain(this.terrain, p[0], p[1])
            : p[2],
        ]),
      );
      const d = Math.hypot(
        s.x - (e.clientX - b.left),
        s.y - (e.clientY - b.top),
      );
      if (s.visible && d < best) [best, index] = [d, i];
    });
    if (index < 0) return;
    // Keep the camera still: OrbitControls listens on the same element.
    e.stopImmediatePropagation();
    this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.dragging = {
      index,
      route: a.route.map((p) => [p[0], p[1]] as [number, number]),
    };
  }
  private moveWaypoint(e: PointerEvent) {
    const p = this.surfacePoint(e);
    if (!p || !this.dragging) return;
    this.dragging.route[this.dragging.index] = p;
    const a = this.world?.assets.find((x) => x.id === this.selected);
    this.setSketch(
      a?.loop
        ? [...this.dragging.route, this.dragging.route[0]]
        : this.dragging.route,
      a ? TEAM_COLORS[a.team] : "#ffffff",
      this.dragging.route.length,
    );
  }
  private dropWaypoint(e: PointerEvent) {
    const { index, route } = this.dragging!;
    this.dragging = null;
    this.controls.enabled = true;
    this.renderer.domElement.releasePointerCapture(e.pointerId);
    this.setSketch(null);
    if (Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 3)
      this.waypointDrag?.(index, route[index][0], route[index][1]);
  }
  /** A grid square's weather at the current sim time. */
  gridCell(key: string) {
    return this.weatherGrid?.cell(key) ?? null;
  }
  /**
   * Compass bearing of screen-up, degrees clockwise from north. Sums the view
   * direction and the camera's up vector on the ground plane so it stays
   * defined both looking straight down and looking at the horizon.
   */
  heading() {
    const f = this.controls.target
      .clone()
      .sub(this.camera.position)
      .normalize();
    const u = new THREE.Vector3(0, 1, 0).applyQuaternion(
      this.camera.quaternion,
    );
    const east = f.x + u.x,
      north = -(f.z + u.z);
    return (THREE.MathUtils.radToDeg(Math.atan2(east, north)) + 360) % 360;
  }
  gridKeyAt(latitude: number, longitude: number) {
    return this.weatherGrid?.keyAtGeographic(latitude, longitude) ?? null;
  }
  setSelectedCell(key: string | null) {
    if (this.weatherGrid?.select(key)) this.invalidate();
  }
  private doubleClick = (e: MouseEvent) => {
    const id = this.pick(e);
    if (id) {
      this.onActivate(id);
    }
  };
  private removeVisual(v: Visual) {
    disposeObject(v.root);
    disposeObject(v.stem);
    disposeObject(v.trail);
    disposeObject(v.goal);
    v.goalMarker.remove();
    v.label.remove();
  }
  dispose() {
    this.disposed = true;
    this.renderLoop.dispose();
    document.removeEventListener("visibilitychange", this.visibilityChanged);
    this.observer.disconnect();
    this.controls.dispose();
    this.navigation.dispose();
    this.zoomMotion.dispose();
    this.detailedTerrain?.dispose();
    this.mapStructures?.dispose();
    this.harbourLayer?.dispose();
    this.seabedContours?.dispose();
    this.weatherGrid?.dispose();
    this.weatherLayer?.dispose();
    this.clouds?.dispose();
    this.catalogueLabels?.dispose();
    this.radarRingAnnotations?.dispose();
    this.emptyHarbourMask.dispose();
    for (const v of this.visuals.values()) this.removeVisual(v);
    this.visuals.clear();
    const texture = this.water.material.uniforms.uHeight.value as THREE.Texture;
    texture.dispose();
    disposeObject(this.scene);
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.overlay.remove();
  }
}
