import * as THREE from "three";
import type { Bounds, Vec3 } from "@gullymop/mapcore";
import type { BuiltScene } from "./meshbuild";
import type { TextureLibrary } from "./textures";
import { VIEW_AXES, axisVector, fit2D, pan2D, screenToWorld2D, zoomAt, type PaneKind, type View2D } from "./views";

/**
 * Draws a map into up to four panes of one WebGL canvas: a 3D view and the
 * three 2D views (top, front, side), the way TrenchBroom lays them out.
 * Sharing one canvas means textures and geometry are uploaded once.
 *
 * Quake coordinates are Z-up. The 3D camera never rolls. The 2D views share
 * one center and one zoom, so panning one pans the others along the same
 * axes, as in TrenchBroom.
 *
 * Objects are sorted into three.js layers so each kind of pane sees only
 * what it should: textured faces in 3D, edges and the grid in 2D.
 */

const L3D = 1;
const L2D = 2;
const LAYER_2D: Record<View2D, number> = { xy: 3, xz: 4, yz: 5 };

const BG_3D = 0x262626; // TrenchBroom's default background (38, 38, 38)
const EDGE_2D = 0xe6e6e6;
export const SELECTION_COLOR = 0xff3b30;

export interface PickHit {
  entityId: string;
  brushId?: string;
  faceId?: string;
  point: Vec3;
  distance: number;
}

export interface GhostPeer {
  id: string;
  name: string;
  /** CSS color, e.g. "#ff8800". */
  color: string;
  position: Vec3;
  direction: Vec3;
}

export interface PaneRect {
  kind: PaneKind;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type HighlightStyle = "self" | "overlay";

interface Ghost {
  group3d: THREE.Group;
  group2d: THREE.Group;
  marker2d: THREE.Sprite;
  beak2d: THREE.Mesh;
  label2d: THREE.Sprite;
  name: string;
  color: string;
  target: THREE.Vector3;
  targetDir: THREE.Vector3;
  dir: THREE.Vector3;
  dispose(): void;
}

const GHOST_RADIUS = 14;
const GHOST_HEIGHT = 40;
/** The camera sits near the top of the ghost, like eyes. */
const GHOST_EYE_OFFSET = 32;

function setLayers(object: THREE.Object3D, ...layers: number[]): void {
  object.traverse((o) => {
    o.layers.disableAll();
    for (const l of layers) o.layers.enable(l);
  });
}

function ghostBodyGeometry(): THREE.BufferGeometry {
  // Sheet-ghost silhouette: flared hem, straight sides, rounded top (radius 0..1, height 0..2).
  const profile = [
    [0.01, 0],
    [1.0, 0],
    [1.02, 0.15],
    [0.98, 0.9],
    [0.88, 1.45],
    [0.6, 1.78],
    [0.0, 1.95],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const geometry = new THREE.LatheGeometry(profile, 28);
  const pos = geometry.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) < 0.01) {
      const angle = Math.atan2(pos.getZ(i), pos.getX(i));
      pos.setY(i, 0.14 * (0.5 + 0.5 * Math.sin(angle * 5)));
    }
  }
  geometry.computeVertexNormals();
  return geometry;
}

function labelCanvas(name: string, color: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 384;
  canvas.height = 72;
  const ctx = canvas.getContext("2d")!;
  ctx.font = "600 34px 'IBM Plex Sans', system-ui, sans-serif";
  const textWidth = Math.min(ctx.measureText(name).width, 330);
  const w = textWidth + 52;
  const x = (canvas.width - w) / 2;
  ctx.fillStyle = "rgba(18, 24, 23, 0.85)";
  ctx.fillRect(x, 8, w, 56);
  ctx.fillStyle = color;
  ctx.fillRect(x + 14, 26, 20, 20);
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(name, x + 42, 37, 330);
  return canvas;
}

/** A small dark tag with a number, for selection dimensions. */
function dimensionCanvas(text: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 192;
  canvas.height = 48;
  const ctx = canvas.getContext("2d")!;
  ctx.font = "500 30px 'IBM Plex Mono', ui-monospace, monospace";
  const w = Math.min(ctx.measureText(text).width, 176) + 16;
  const x = (canvas.width - w) / 2;
  ctx.fillStyle = "rgba(18, 24, 23, 0.82)";
  ctx.fillRect(x, 4, w, 40);
  ctx.fillStyle = "#ff8a8a";
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText(text, canvas.width / 2, 25, 176);
  return canvas;
}

interface DimensionTags {
  bounds: Bounds;
  tags: Record<View2D, { across: THREE.Sprite; down: THREE.Sprite }>;
  /** X, Y and Z sizes along the bounds' bottom edges in the 3D view. */
  tags3d: [THREE.Sprite, THREE.Sprite, THREE.Sprite];
}

const formatLength = (n: number): string => (Math.abs(n - Math.round(n)) < 0.01 ? String(Math.round(n)) : n.toFixed(2));

function makeSprite(canvas: HTMLCanvasElement, opacity = 0.95): THREE.Sprite {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true, opacity, sizeAttenuation: false });
  const sprite = new THREE.Sprite(material);
  sprite.renderOrder = 1000;
  return sprite;
}

function markerCanvas(color: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#121817";
  ctx.beginPath();
  ctx.arc(32, 32, 30, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(32, 32, 24, 0, Math.PI * 2);
  ctx.fill();
  return canvas;
}

function makeGhost(peer: GhostPeer): Ghost {
  // 3D: a little sheet ghost where their camera is, with a name label.
  const group3d = new THREE.Group();
  const bodyGeometry = ghostBodyGeometry();
  const bodyMaterial = new THREE.MeshLambertMaterial({
    color: new THREE.Color(peer.color),
    emissive: new THREE.Color(peer.color).multiplyScalar(0.35),
    transparent: true,
    opacity: 0.88,
    side: THREE.DoubleSide,
  });
  const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
  body.rotation.x = Math.PI / 2; // lathe axis Y -> world Z
  body.scale.set(GHOST_RADIUS, GHOST_HEIGHT / 2, GHOST_RADIUS);
  group3d.add(body);
  const eyeGeometry = new THREE.SphereGeometry(2.4, 12, 8);
  const eyeMaterial = new THREE.MeshBasicMaterial({ color: 0x14161c });
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeometry, eyeMaterial);
    eye.position.set(GHOST_RADIUS * 0.86, side * GHOST_RADIUS * 0.36, GHOST_HEIGHT * 0.66);
    group3d.add(eye);
  }
  const label3d = makeSprite(labelCanvas(peer.name, peer.color), 0.92);
  label3d.scale.set(0.055 * (384 / 72), 0.055, 1);
  label3d.position.set(0, 0, GHOST_HEIGHT + 12);
  group3d.add(label3d);
  setLayers(group3d, L3D);

  // 2D: a dot with a beak pointing where they look, and their name above.
  const group2d = new THREE.Group();
  const marker2d = makeSprite(markerCanvas(peer.color), 1);
  group2d.add(marker2d);
  const beakGeometry = new THREE.ConeGeometry(0.45, 1, 3);
  const beakMaterial = new THREE.MeshBasicMaterial({ color: new THREE.Color(peer.color), depthTest: false });
  const beak2d = new THREE.Mesh(beakGeometry, beakMaterial);
  beak2d.renderOrder = 1000;
  group2d.add(beak2d);
  const label2d = makeSprite(labelCanvas(peer.name, peer.color), 0.92);
  label2d.center.set(0.5, -0.45);
  group2d.add(label2d);
  setLayers(group2d, L2D);

  const target = new THREE.Vector3(...peer.position);
  const dir = new THREE.Vector3(...peer.direction).normalize();
  group3d.position.set(target.x, target.y, target.z - GHOST_EYE_OFFSET);
  group2d.position.copy(target);

  return {
    group3d,
    group2d,
    marker2d,
    beak2d,
    label2d,
    name: peer.name,
    color: peer.color,
    target,
    targetDir: dir.clone(),
    dir,
    dispose() {
      bodyGeometry.dispose();
      bodyMaterial.dispose();
      eyeGeometry.dispose();
      eyeMaterial.dispose();
      beakGeometry.dispose();
      beakMaterial.dispose();
      for (const s of [label3d, marker2d, label2d]) {
        s.material.map?.dispose();
        s.material.dispose();
      }
    },
  };
}

const GRID_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const GRID_FRAGMENT = /* glsl */ `
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uGrid;
uniform float uPixel;
uniform float uShow;
uniform vec3 uBg;
uniform vec3 uMinor;
uniform vec3 uMajor;
uniform vec3 uRightAxis;
uniform vec3 uUpAxis;
varying vec3 vWorld;

float lineAt(float coord, float spacing) {
  float d = abs(coord - spacing * floor(coord / spacing + 0.5));
  return 1.0 - smoothstep(0.0, 1.0, d / uPixel);
}

void main() {
  float a = dot(vWorld, uRight);
  float b = dot(vWorld, uUp);
  vec3 col = uBg;
  if (uShow > 0.5) {
    float g = uGrid;
    for (int i = 0; i < 12; i++) {
      if (g / uPixel >= 5.0) break;
      g *= 2.0;
    }
    float major = max(64.0, g * 4.0);
    float minorLine = max(lineAt(a, g), lineAt(b, g));
    float majorLine = max(lineAt(a, major), lineAt(b, major));
    col = mix(col, uMinor, minorLine);
    col = mix(col, uMajor, majorLine);
  }
  col = mix(col, uUpAxis, lineAt(a, 1.0e9) * 0.9);
  col = mix(col, uRightAxis, lineAt(b, 1.0e9) * 0.9);
  gl_FragColor = vec4(col, 1.0);
}`;

const srgb = (hex: number): THREE.Vector3 =>
  new THREE.Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);

/** Axis colors as in TrenchBroom: X red, Y green, Z blue. */
const AXIS_COLORS = [0xff3d00, 0x4a9400, 0x109cff];

export class MapViewer {
  /** The element holding the canvas; the editor places it behind the pane frames. */
  readonly el: HTMLDivElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera3d = new THREE.PerspectiveCamera(90, 1, 1, 100000);
  private cams2d: Record<View2D, THREE.OrthographicCamera>;
  private grids: Record<View2D, THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>>;
  private dimensions: DimensionTags | null = null;

  /** Shared by the 2D views. */
  center2d: Vec3 = [0, 0, 0];
  /** Pixels per world unit in the 2D views. */
  zoom2d = 0.5;
  /** 3D camera orientation (radians). */
  yaw = Math.atan2(0.8, -0.6);
  pitch = -0.45;
  /** Walk mode: moves the 3D camera instead of flying (returns the new eye position, or null if unchanged). */
  walk: ((dt: number, keys: ReadonlySet<string>, yaw: number, eye: Vec3) => Vec3 | null) | undefined;
  /** Units per second for W A S D flying. */
  flySpeed = 640;

  /** Called (throttled) when the 3D camera moves, so presence can be shared. */
  onCameraChange: ((position: Vec3, direction: Vec3) => void) | undefined;
  /** Called (unthrottled) whenever the 3D camera has moved, before the frame draws. */
  onCameraMoved: (() => void) | undefined;
  /** Point entity models, when a game folder is open. */
  models: { get(ref: import("@gullymop/mapcore").ModelRef): { parts: Array<{ geometry: THREE.BufferGeometry; material: THREE.MeshBasicMaterial }> } | null } | undefined;
  private lastMoved = new THREE.Vector3(Number.NaN, 0, 0);
  /** Which pane the keyboard talks to (TrenchBroom: focus follows the mouse). */
  focused: PaneKind = "3d";

  private paneEls: Array<{ kind: PaneKind; el: HTMLElement }> = [];
  private rects: PaneRect[] = [];
  private content = new THREE.Group();
  private overlay = new THREE.Group();
  private highlights = new Map<string, THREE.Group>();
  private overlays = new Map<string, THREE.Group>();
  private ghosts = new Map<string, Ghost>();
  private layerGroups = new Map<string, THREE.Group>();
  private materials: Array<THREE.MeshLambertMaterial | THREE.MeshBasicMaterial> = [];
  /** GPU buffers of the current batches and edges, by their (reused) arrays. */
  private geometryCache = new Map<Float32Array, THREE.BufferGeometry>();
  private disposables: Array<{ dispose(): void }> = [];
  private preview: THREE.Group | null = null;
  private wireframe = false;
  private gridSize = 8;
  private gridShown = true;
  private sceneSize = 1000;
  private keys = new Set<string>();
  private last = performance.now();
  private raycaster = new THREE.Raycaster();
  private lastSent = { time: 0, pos: new THREE.Vector3(1e9, 0, 0), dir: new THREE.Vector3() };
  /** Set when something changed; the views only redraw then (saves battery when idle). */
  private dirty = true;
  private rectKey = "";
  /** Look sensitivity multiplier and whether up/down is inverted (Preferences). */
  lookSensitivity = 1;
  invertLook = false;

  /** Asks for a redraw on the next frame. */
  /**
   * A small picture of a model (for the entity browser), drawn off screen
   * with the same WebGL context. Returns a data: URL, or null when WebGL fails.
   */
  renderThumbnail(parts: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material }>, bounds: { min: Vec3; max: Vec3 }, size = 64): string | null {
    const r = this.renderer;
    const scene = new THREE.Scene();
    for (const p of parts) scene.add(new THREE.Mesh(p.geometry, p.material));
    const c = new THREE.Vector3((bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2, (bounds.min[2] + bounds.max[2]) / 2);
    const radius = Math.max(1, Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]) / 2);
    const camera = new THREE.PerspectiveCamera(35, 1, radius / 50, radius * 20);
    camera.up.set(0, 0, 1);
    const dir = new THREE.Vector3(1, -1.4, 0.9).normalize();
    camera.position.copy(c).addScaledVector(dir, radius / Math.sin((35 / 2) * (Math.PI / 180)));
    camera.lookAt(c);
    const target = new THREE.WebGLRenderTarget(size, size, { colorSpace: THREE.SRGBColorSpace });
    const pixels = new Uint8Array(size * size * 4);
    const oldColor = r.getClearColor(new THREE.Color());
    const oldAlpha = r.getClearAlpha();
    try {
      r.setScissorTest(false);
      r.setRenderTarget(target);
      r.setClearColor(0x000000, 0);
      r.clear();
      r.render(scene, camera);
      r.readRenderTargetPixels(target, 0, 0, size, size, pixels);
    } catch {
      return null;
    } finally {
      r.setRenderTarget(null);
      r.setClearColor(oldColor, oldAlpha);
      target.dispose();
      this.invalidate();
    }
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const img = new ImageData(size, size);
    // WebGL rows run bottom up.
    for (let y = 0; y < size; y++) img.data.set(pixels.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);
    canvas.getContext("2d")?.putImageData(img, 0, 0);
    return canvas.toDataURL("image/png");
  }

  invalidate(): void {
    this.dirty = true;
  }

  setFov(degrees: number): void {
    this.camera3d.fov = degrees;
    this.camera3d.updateProjectionMatrix();
    this.invalidate();
  }

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "viewer-canvas";
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.autoClear = false;
    this.el.appendChild(this.renderer.domElement);

    this.scene.add(this.content, this.overlay, this.camera3d);
    this.camera3d.up.set(0, 0, 1);
    this.camera3d.position.set(400, -400, 300);
    this.camera3d.layers.set(L3D);
    this.applyLook();

    const hemi = new THREE.HemisphereLight(0xffffff, 0x70707c, 1.7);
    hemi.layers.enableAll();
    this.scene.add(hemi);
    const headlight = new THREE.DirectionalLight(0xffffff, 1.6);
    headlight.layers.enableAll();
    headlight.position.set(0.3, 0.2, 1);
    this.camera3d.add(headlight);
    this.camera3d.add(headlight.target);
    headlight.target.position.set(0, 0, -1);

    const cam = (kind: View2D): THREE.OrthographicCamera => {
      const c = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 400000);
      c.layers.set(L2D);
      c.layers.enable(LAYER_2D[kind]);
      const a = VIEW_AXES[kind];
      c.up.set(...axisVector(a.up));
      return c;
    };
    this.cams2d = { xy: cam("xy"), xz: cam("xz"), yz: cam("yz") };

    const grid = (kind: View2D): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> => {
      const a = VIEW_AXES[kind];
      const material = new THREE.ShaderMaterial({
        vertexShader: GRID_VERTEX,
        fragmentShader: GRID_FRAGMENT,
        depthTest: false,
        depthWrite: false,
        uniforms: {
          uRight: { value: new THREE.Vector3(...axisVector(a.right)) },
          uUp: { value: new THREE.Vector3(...axisVector(a.up)) },
          uGrid: { value: 8 },
          uPixel: { value: 1 },
          uShow: { value: 1 },
          uBg: { value: srgb(0x232a29) },
          uMinor: { value: srgb(0x34403e) },
          uMajor: { value: srgb(0x4d5d5a) },
          uRightAxis: { value: srgb(AXIS_COLORS[a.right]!) },
          uUpAxis: { value: srgb(AXIS_COLORS[a.up]!) },
        },
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
      // Turn the plane (XY by default) to face out of this view.
      const normal = new THREE.Vector3(...axisVector(a.normal, a.normalSign));
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      mesh.renderOrder = -1000;
      mesh.frustumCulled = false;
      setLayers(mesh, LAYER_2D[kind]);
      this.scene.add(mesh);
      return mesh;
    };
    this.grids = { xy: grid("xy"), xz: grid("xz"), yz: grid("yz") };

    new ResizeObserver(() => this.resize()).observe(this.el);

    window.addEventListener("keydown", (e) => {
      if (this.typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      this.keys.add(e.code);
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("blur", () => this.keys.clear());

    this.renderer.setAnimationLoop(() => this.frame());
  }

  // ---- panes ------------------------------------------------------------------

  /** The pane frames laid out by the editor; the canvas draws into their rectangles. */
  setPanes(panes: Array<{ kind: PaneKind; el: HTMLElement }>): void {
    this.invalidate();
    this.paneEls = panes;
    if (!panes.some((p) => p.kind === this.focused) && panes[0]) this.focused = panes[0].kind;
  }

  private updateRects(): void {
    const base = this.el.getBoundingClientRect();
    this.rects = this.paneEls.map(({ kind, el }) => {
      const r = el.getBoundingClientRect();
      return { kind, x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
    });
  }

  /** The pane under a screen position, with its rectangle in client coordinates. */
  paneAt(clientX: number, clientY: number): PaneRect | null {
    for (const { kind, el } of this.paneEls) {
      const r = el.getBoundingClientRect();
      if (clientX >= r.left && clientX < r.right && clientY >= r.top && clientY < r.bottom) {
        return { kind, x: r.left, y: r.top, w: r.width, h: r.height };
      }
    }
    return null;
  }

  paneRect(kind: PaneKind): PaneRect | null {
    const p = this.paneEls.find((x) => x.kind === kind);
    if (!p) return null;
    const r = p.el.getBoundingClientRect();
    return { kind, x: r.left, y: r.top, w: r.width, h: r.height };
  }

  hasPane(kind: PaneKind): boolean {
    return this.paneEls.some((p) => p.kind === kind);
  }

  private typing(e: KeyboardEvent): boolean {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable);
  }

  private resize(): void {
    this.invalidate();
    const w = Math.max(1, this.el.clientWidth);
    const h = Math.max(1, this.el.clientHeight);
    this.renderer.setSize(w, h);
  }

  // ---- frame ------------------------------------------------------------------

  private frame(): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (this.fly(dt)) this.dirty = true;
    if (this.animateGhosts(dt)) this.dirty = true;
    this.reportCamera(now);
    if (this.onCameraMoved && !this.camera3d.position.equals(this.lastMoved)) {
      this.lastMoved.copy(this.camera3d.position);
      this.onCameraMoved();
    }
    this.updateRects();
    const key = this.rects.map((r) => `${r.kind}:${r.x},${r.y},${r.w},${r.h}`).join("|");
    if (key !== this.rectKey) {
      this.rectKey = key;
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.render();
  }

  // ---- compass: which way X, Y and Z point, in the 3D view's corner ----------------------------

  private compass: { scene: THREE.Scene; camera: THREE.OrthographicCamera } | null = null;
  /** True while taking a picture (no compass in it). */
  private capturing = false;

  private renderCompass(x: number, y: number): void {
    if (!this.compass) {
      const scene = new THREE.Scene();
      const axes: Array<[THREE.Vector3, number]> = [
        [new THREE.Vector3(1, 0, 0), 0xff6b6b],
        [new THREE.Vector3(0, 1, 0), 0x69db7c],
        [new THREE.Vector3(0, 0, 1), 0x74c0fc],
      ];
      for (const [dir, color] of axes) {
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.75, 8), new THREE.MeshBasicMaterial({ color }));
        const tip = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.3, 12), new THREE.MeshBasicMaterial({ color }));
        // Cylinders and cones stand along +Y; turn them onto the axis.
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        shaft.quaternion.copy(q);
        tip.quaternion.copy(q);
        shaft.position.copy(dir).multiplyScalar(0.375);
        tip.position.copy(dir).multiplyScalar(0.9);
        scene.add(shaft, tip);
      }
      const camera = new THREE.OrthographicCamera(-1.25, 1.25, 1.25, -1.25, 0.1, 10);
      this.compass = { scene, camera };
    }
    const { scene, camera } = this.compass;
    camera.quaternion.copy(this.camera3d.quaternion);
    camera.position.copy(this.lookDirection()).multiplyScalar(-4);
    camera.updateMatrixWorld();
    const size = 56;
    const r = this.renderer;
    r.setViewport(x + 8, y + 8, size, size);
    r.setScissor(x + 8, y + 8, size, size);
    r.clearDepth();
    r.render(scene, camera);
  }

  private render(): void {
    const r = this.renderer;
    const fullH = this.el.clientHeight;
    r.setScissorTest(false);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.setScissorTest(true);
    for (const rect of this.rects) {
      if (rect.w < 2 || rect.h < 2) continue;
      const y = fullH - rect.y - rect.h;
      r.setViewport(rect.x, y, rect.w, rect.h);
      r.setScissor(rect.x, y, rect.w, rect.h);
      if (rect.kind === "3d") {
        r.setClearColor(BG_3D, 1);
        r.clear();
        this.camera3d.aspect = rect.w / rect.h;
        this.camera3d.updateProjectionMatrix();
        this.place3DDimensions(rect.h);
        r.render(this.scene, this.camera3d);
        if (!this.capturing) this.renderCompass(rect.x, y);
      } else {
        r.clear();
        const cam = this.place2D(rect.kind, rect.w, rect.h);
        r.render(this.scene, cam);
      }
    }
    r.setScissorTest(false);
  }

  private place2D(kind: View2D, w: number, h: number): THREE.OrthographicCamera {
    const cam = this.cams2d[kind];
    const a = VIEW_AXES[kind];
    const halfW = w / 2 / this.zoom2d;
    const halfH = h / 2 / this.zoom2d;
    cam.left = -halfW;
    cam.right = halfW;
    cam.top = halfH;
    cam.bottom = -halfH;
    const c = new THREE.Vector3(...this.center2d);
    const normal = new THREE.Vector3(...axisVector(a.normal, a.normalSign));
    cam.position.copy(c).addScaledVector(normal, 200000);
    cam.lookAt(c);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();

    const grid = this.grids[kind];
    grid.position.copy(c);
    const extent = Math.max(halfW, halfH) * 4;
    grid.scale.set(extent, extent, 1);
    const u = grid.material.uniforms;
    u["uGrid"]!.value = this.gridSize;
    u["uPixel"]!.value = 1 / this.zoom2d;
    u["uShow"]!.value = this.gridShown ? 1 : 0;

    // Ghost markers and dimension tags keep a fixed on-screen size.
    const s = 1 / this.zoom2d;
    if (this.dimensions) {
      const { bounds: b, tags } = this.dimensions;
      const { across, down } = tags[kind];
      const mid = (i: number) => (b.min[i]! + b.max[i]!) / 2;
      const pos = (right: number, up: number): THREE.Vector3 => {
        const v = [0, 0, 0];
        v[a.right] = right;
        v[a.up] = up;
        v[a.normal] = b.max[a.normal]!;
        return new THREE.Vector3(v[0], v[1], v[2]);
      };
      across.position.copy(pos(mid(a.right), b.max[a.up]! + 14 * s));
      down.position.copy(pos(b.min[a.right]! - 38 * s, mid(a.up)));
      for (const t of [across, down]) t.scale.set(80 * s, 20 * s, 1);
    }
    for (const g of this.ghosts.values()) {
      g.marker2d.scale.set(16 * s, 16 * s, 1);
      g.label2d.scale.set(100 * s * (384 / 72) * 0.24, 100 * s * 0.24, 1);
      g.beak2d.scale.set(12 * s, 14 * s, 12 * s);
      g.beak2d.position.copy(g.dir).multiplyScalar(14 * s);
    }
    return cam;
  }

  private reportCamera(now: number): void {
    if (!this.onCameraChange || now - this.lastSent.time < 66) return;
    const dir = this.lookDirection();
    const moved = this.camera3d.position.distanceTo(this.lastSent.pos) > 0.5 || dir.distanceTo(this.lastSent.dir) > 0.002;
    if (!moved) return;
    this.lastSent = { time: now, pos: this.camera3d.position.clone(), dir };
    const p = this.camera3d.position;
    this.onCameraChange([p.x, p.y, p.z], [dir.x, dir.y, dir.z]);
  }

  /** Forces the next camera report (e.g. right after joining a room). */
  resendCamera(): void {
    this.lastSent.pos.set(1e9, 0, 0);
  }

  // ---- 3D camera ----------------------------------------------------------------

  lookDirection(): THREE.Vector3 {
    return new THREE.Vector3(
      Math.cos(this.pitch) * Math.cos(this.yaw),
      Math.cos(this.pitch) * Math.sin(this.yaw),
      Math.sin(this.pitch),
    );
  }

  private applyLook(): void {
    this.invalidate();
    this.camera3d.lookAt(this.camera3d.position.clone().add(this.lookDirection()));
    this.camera3d.updateMatrixWorld();
  }

  /** Right mouse drag: turn the camera in place. */
  look(dx: number, dy: number): void {
    const s = 0.004 * this.lookSensitivity;
    this.yaw -= dx * s;
    this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch - dy * s * (this.invertLook ? -1 : 1)));
    this.applyLook();
  }

  /** Alt + right drag: circle around `pivot`, keeping it in view. */
  orbit(pivot: Vec3, dx: number, dy: number): void {
    const p = new THREE.Vector3(...pivot);
    const offset = this.camera3d.position.clone().sub(p);
    const radius = offset.length();
    if (radius < 1e-3) return;
    const yaw = Math.atan2(offset.y, offset.x) - dx * 0.006;
    let pitch = Math.asin(Math.max(-1, Math.min(1, offset.z / radius))) + dy * 0.006;
    pitch = Math.max(-1.5, Math.min(1.5, pitch));
    offset.set(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)).multiplyScalar(radius);
    this.camera3d.position.copy(p).add(offset);
    const d = p.clone().sub(this.camera3d.position).normalize();
    this.yaw = Math.atan2(d.y, d.x);
    this.pitch = Math.asin(Math.max(-1, Math.min(1, d.z)));
    this.applyLook();
  }

  /** Middle drag: slide sideways and up/down. `distance` keeps the grabbed point under the cursor. */
  pan3D(dx: number, dy: number, distance: number, paneHeight: number): void {
    this.invalidate();
    const perPixel = (2 * distance * Math.tan((this.camera3d.fov * Math.PI) / 360)) / Math.max(1, paneHeight);
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera3d.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera3d.matrixWorld, 1);
    this.camera3d.position.addScaledVector(right, -dx * perPixel).addScaledVector(up, dy * perPixel);
    this.camera3d.updateMatrixWorld();
  }

  /** Wheel: move along the view direction (or towards `toward`, a direction). */
  dolly(amount: number, toward?: THREE.Vector3): void {
    this.invalidate();
    const d = toward ?? this.lookDirection();
    this.camera3d.position.addScaledVector(d, amount);
    this.camera3d.updateMatrixWorld();
  }

  /** The pick ray through a screen position in a pane. */
  ray(kind: PaneKind, clientX: number, clientY: number): { origin: Vec3; dir: Vec3 } | null {
    if (!this.setRay(kind, clientX, clientY)) return null;
    const o = this.raycaster.ray.origin;
    const d = this.raycaster.ray.direction;
    return { origin: [o.x, o.y, o.z], dir: [d.x, d.y, d.z] };
  }

  /** Ray direction through a screen position in the 3D pane. */
  rayDirection(clientX: number, clientY: number): THREE.Vector3 {
    this.setRay("3d", clientX, clientY);
    return this.raycaster.ray.direction.clone();
  }

  private fly(dt: number): boolean {
    if (this.walk) {
      // Walk mode: keys count only while the 3D view has focus, gravity always.
      const p = this.camera3d.position;
      const next = this.walk(dt, this.focused === "3d" ? this.keys : new Set(), this.yaw, [p.x, p.y, p.z]);
      if (!next) return false;
      this.camera3d.position.set(...next);
      this.camera3d.updateMatrixWorld();
      return true;
    }
    if (this.keys.size === 0 || this.focused !== "3d") return false;
    const forward = this.lookDirection();
    const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 0, 1)).normalize();
    const move = new THREE.Vector3();
    if (this.keys.has("KeyW")) move.add(forward);
    if (this.keys.has("KeyS")) move.sub(forward);
    if (this.keys.has("KeyD")) move.add(right);
    if (this.keys.has("KeyA")) move.sub(right);
    if (this.keys.has("KeyQ")) move.z += 1;
    if (this.keys.has("KeyX")) move.z -= 1;
    if (move.lengthSq() === 0) return false;
    const boost = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") ? 2.5 : 1;
    move.normalize().multiplyScalar(this.flySpeed * boost * dt);
    this.camera3d.position.add(move);
    this.camera3d.updateMatrixWorld();
    return true;
  }

  /** Right drag + wheel adjusts the fly speed, as in TrenchBroom. */
  changeFlySpeed(steps: number): void {
    this.flySpeed = Math.min(8000, Math.max(32, this.flySpeed * Math.pow(1.25, steps)));
  }

  /** The horizontal direction the 3D camera faces, as a unit vector in the XY plane. */
  horizontalForward(): [number, number] {
    return [Math.cos(this.yaw), Math.sin(this.yaw)];
  }

  // ---- 2D cameras ---------------------------------------------------------------

  pan2D(kind: View2D, dx: number, dy: number): void {
    this.invalidate();
    this.center2d = pan2D(kind, this.center2d, this.zoom2d, dx, dy);
  }

  zoom2DAt(kind: View2D, clientX: number, clientY: number, factor: number): void {
    this.invalidate();
    const r = this.paneRect(kind);
    if (!r) return;
    const z = zoomAt(kind, this.center2d, this.zoom2d, clientX - r.x, clientY - r.y, r.w, r.h, factor);
    this.center2d = z.center;
    this.zoom2d = z.zoom;
  }

  /** World point under the cursor in a 2D view; depth is the views' shared center. */
  worldAt2D(kind: View2D, clientX: number, clientY: number): Vec3 | null {
    const r = this.paneRect(kind);
    if (!r) return null;
    return screenToWorld2D(kind, this.center2d, this.zoom2d, clientX - r.x, clientY - r.y, r.w, r.h);
  }

  // ---- content -----------------------------------------------------------------

  /** Replaces what is shown. `hiddenLayers` start invisible. */
  setContent(built: BuiltScene, textures: TextureLibrary, hiddenLayers: Set<string>, options: { keepCamera?: boolean } = {}): void {
    this.invalidate();
    this.clearContent();
    const materialFor = new Map<string, THREE.MeshLambertMaterial>();
    const material = (name: string): THREE.MeshLambertMaterial => {
      let m = materialFor.get(name);
      if (!m) {
        m = new THREE.MeshLambertMaterial({
          map: textures.get(name).texture,
          alphaTest: 0.5,
          wireframe: this.wireframe,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        });
        addFaceGrid(m, this.faceGrid);
        materialFor.set(name, m);
        this.materials.push(m);
        this.disposables.push(m);
      }
      return m;
    };
    const groupFor = (layerId: string): THREE.Group => {
      let g = this.layerGroups.get(layerId);
      if (!g) {
        g = new THREE.Group();
        g.visible = !hiddenLayers.has(layerId);
        this.layerGroups.set(layerId, g);
        this.content.add(g);
      }
      return g;
    };

    // GPU buffers are kept for batches the scene builder handed back unchanged
    // (the same arrays), so an edit only uploads the batches it touched.
    const previous = this.geometryCache;
    const next = new Map<Float32Array, THREE.BufferGeometry>();
    const geometryOf = (key: Float32Array, make: () => THREE.BufferGeometry): THREE.BufferGeometry => {
      let g = next.get(key) ?? previous.get(key);
      if (!g) g = make();
      next.set(key, g);
      return g;
    };
    for (const [layerId, batches] of built.batches) {
      const group = groupFor(layerId);
      for (const batch of batches) {
        const geometry = geometryOf(batch.positions, () => {
          const g = new THREE.BufferGeometry();
          g.setAttribute("position", new THREE.BufferAttribute(batch.positions, 3));
          g.setAttribute("normal", new THREE.BufferAttribute(batch.normals, 3));
          g.setAttribute("uv", new THREE.BufferAttribute(batch.uvs, 2));
          return g;
        });
        const mesh = new THREE.Mesh(geometry, material(batch.texture));
        mesh.userData["owners"] = batch.owners;
        mesh.layers.set(L3D);
        group.add(mesh);
      }
    }

    // Brush edges: bright in 2D, faint in 3D.
    const edge2d = new THREE.LineBasicMaterial({ color: EDGE_2D });
    const edge3d = new THREE.LineBasicMaterial({ color: 0xe6e6e6, transparent: true, opacity: 0.22 });
    this.disposables.push(edge2d, edge3d);
    for (const [layerId, segments] of built.edges) {
      if (segments.length === 0) continue;
      const geometry = geometryOf(segments, () => {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(segments, 3));
        return g;
      });
      const lines2d = new THREE.LineSegments(geometry, edge2d);
      lines2d.layers.set(L2D);
      lines2d.raycast = () => undefined;
      const lines3d = new THREE.LineSegments(geometry, edge3d);
      lines3d.layers.set(L3D);
      lines3d.raycast = () => undefined;
      groupFor(layerId).add(lines2d, lines3d);
    }

    for (const [key, g] of previous) if (!next.has(key)) g.dispose();
    this.geometryCache = next;

    const edgeMaterials = new Map<string, THREE.LineBasicMaterial>();
    for (const p of built.points) {
      const size = new THREE.Vector3(p.size.max[0] - p.size.min[0], p.size.max[1] - p.size.min[1], p.size.max[2] - p.size.min[2]);
      const box = new THREE.BoxGeometry(size.x, size.y, size.z);
      const fill = new THREE.MeshBasicMaterial({
        color: new THREE.Color(p.color[0], p.color[1], p.color[2]),
        transparent: true,
        opacity: 0.55,
      });
      const mesh = new THREE.Mesh(box, fill);
      mesh.layers.set(L3D);
      mesh.position.set(
        p.origin[0] + (p.size.min[0] + p.size.max[0]) / 2,
        p.origin[1] + (p.size.min[1] + p.size.max[1]) / 2,
        p.origin[2] + (p.size.min[2] + p.size.max[2]) / 2,
      );
      const edgeKey = p.color.join(",");
      let edgeMat = edgeMaterials.get(edgeKey);
      if (!edgeMat) {
        edgeMat = new THREE.LineBasicMaterial({ color: new THREE.Color(...p.color).lerp(new THREE.Color(1, 1, 1), 0.5) });
        edgeMaterials.set(edgeKey, edgeMat);
        this.disposables.push(edgeMat);
      }
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), edgeMat);
      edges.layers.enable(L3D);
      edges.layers.enable(L2D);
      edges.raycast = () => undefined;
      mesh.add(edges);
      this.disposables.push(box, fill, edges.geometry);
      mesh.userData["entityId"] = p.entityId;
      groupFor(p.layerId).add(mesh);
      // A model, when the game folder has it: shown in 3D in place of the filled box
      // (the box stays for picking, and as the outline in the 2D views).
      const model = p.model ? this.models?.get(p.model) : null;
      if (model) {
        fill.visible = false;
        edges.layers.disable(L3D);
        const holder = new THREE.Group();
        holder.position.set(...p.origin);
        const d = Math.PI / 180;
        // Quake: yaw about Z, then pitch (negated for models) about Y, then roll about X.
        holder.rotation.set(p.angles[2] * d, -p.angles[0] * d, p.angles[1] * d, "ZYX");
        for (const part of model.parts) {
          const m = new THREE.Mesh(part.geometry, part.material);
          m.layers.set(L3D);
          m.raycast = () => undefined;
          m.userData["entityId"] = p.entityId;
          holder.add(m);
          if (!this.materials.includes(part.material)) this.materials.push(part.material);
        }
        groupFor(p.layerId).add(holder);
      }
    }

    // Red markers over broken brushes, visible through geometry.
    const markerGeometry = new THREE.OctahedronGeometry(10);
    const markerMaterial = new THREE.MeshBasicMaterial({ color: 0xff3b30, depthTest: false });
    this.disposables.push(markerGeometry, markerMaterial);
    for (const problem of built.problems) {
      if (!problem.center) continue;
      const marker = new THREE.Mesh(markerGeometry, markerMaterial);
      marker.position.set(...problem.center);
      marker.renderOrder = 999;
      marker.raycast = () => undefined;
      marker.layers.enable(L3D);
      marker.layers.enable(L2D);
      groupFor(problem.layerId).add(marker);
    }

    this.sceneSize = built.bounds ? this.extent(built.bounds) : 1000;
    this.camera3d.far = Math.max(20000, this.sceneSize * 20);
    this.camera3d.updateProjectionMatrix();
    if (!options.keepCamera) this.frameBounds(built.bounds);
  }

  clear(): void {
    this.invalidate();
    this.clearContent();
    for (const g of this.geometryCache.values()) g.dispose();
    this.geometryCache.clear();
    this.sceneSize = 1000;
  }

  private clearContent(): void {
    this.content.clear();
    this.layerGroups.clear();
    this.materials = [];
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  setLayerVisible(layerId: string, visible: boolean): void {
    this.invalidate();
    const g = this.layerGroups.get(layerId);
    if (g) g.visible = visible;
  }

  setWireframe(on: boolean): void {
    this.invalidate();
    this.wireframe = on;
    for (const m of this.materials) m.wireframe = on;
  }

  setGrid(size: number, shown: boolean): void {
    this.invalidate();
    this.gridSize = size;
    this.gridShown = shown;
    this.faceGrid.uFaceGrid.value = size;
    this.faceGrid.uFaceGridOn.value = shown ? 1 : 0;
  }

  /** Grid lines drawn on brush faces in the 3D view (shared by every face material). */
  private faceGrid = { uFaceGrid: { value: 8 }, uFaceGridOn: { value: 1 } };

  // ---- picking -------------------------------------------------------------------

  private setRay(kind: PaneKind, clientX: number, clientY: number): boolean {
    const r = this.paneRect(kind);
    if (!r) return false;
    const ndc = new THREE.Vector2(((clientX - r.x) / r.w) * 2 - 1, -(((clientY - r.y) / r.h) * 2 - 1));
    if (kind === "3d") {
      this.camera3d.aspect = r.w / r.h;
      this.camera3d.updateProjectionMatrix();
      this.raycaster.setFromCamera(ndc, this.camera3d);
    } else {
      this.raycaster.setFromCamera(ndc, this.place2D(kind, r.w, r.h));
    }
    return true;
  }

  /** The first surface at the middle of the 3D view, if any. */
  pick3dCenter(): Vec3 | null {
    const r = this.paneRect("3d");
    if (!r) return null;
    return this.pickAll("3d", r.x + r.w / 2, r.y + r.h / 2)[0]?.point ?? null;
  }

  /** Everything under a screen position, nearest first, one entry per brush or point entity. */
  pickAll(kind: PaneKind, clientX: number, clientY: number): PickHit[] {
    if (!this.setRay(kind, clientX, clientY)) return [];
    this.raycaster.layers.set(L3D);
    const hits = this.raycaster.intersectObjects(this.content.children, true);
    const out: PickHit[] = [];
    const seen = new Set<string>();
    for (const hit of hits) {
      let visible = true;
      for (let o: THREE.Object3D | null = hit.object; o; o = o.parent) if (!o.visible) visible = false;
      if (!visible) continue;
      const point: Vec3 = [hit.point.x, hit.point.y, hit.point.z];
      const owners = hit.object.userData["owners"] as Array<{ entityId: string; brushId: string; faceId: string }> | undefined;
      if (owners && hit.faceIndex != null) {
        const owner = owners[hit.faceIndex];
        if (owner && !seen.has(owner.brushId)) {
          seen.add(owner.brushId);
          out.push({ entityId: owner.entityId, brushId: owner.brushId, faceId: owner.faceId, point, distance: hit.distance });
        }
        continue;
      }
      const entityId = hit.object.userData["entityId"] as string | undefined;
      if (entityId && !seen.has(entityId)) {
        seen.add(entityId);
        out.push({ entityId, point, distance: hit.distance });
      }
    }
    return out;
  }

  /** Where a screen ray meets a plane through `point` with the given normal. */
  pointOnPlane(kind: PaneKind, clientX: number, clientY: number, normal: Vec3, point: Vec3): Vec3 | null {
    if (!this.setRay(kind, clientX, clientY)) return null;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...normal), new THREE.Vector3(...point));
    const out = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(plane, out) ? [out.x, out.y, out.z] : null;
  }

  // ---- overlays ----------------------------------------------------------------------

  /**
   * Draws (or removes, if `segments` is empty) an outline under a key. "self"
   * is TrenchBroom's selection look: solid where visible, faint where hidden.
   */
  setHighlight(key: string, segments: Float32Array | null, color: number | string, style: HighlightStyle = "overlay"): void {
    this.invalidate();
    const old = this.highlights.get(key);
    if (old) {
      this.overlay.remove(old);
      old.traverse((o) => {
        if (o instanceof THREE.LineSegments) (o.material as THREE.Material).dispose();
      });
      (old.children[0] as THREE.LineSegments | undefined)?.geometry.dispose();
      this.highlights.delete(key);
    }
    if (!segments || segments.length === 0) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(segments, 3));
    const group = new THREE.Group();
    const line = (layers: number[], depthTest: boolean, opacity: number, order: number): void => {
      const l = new THREE.LineSegments(
        geometry,
        new THREE.LineBasicMaterial({ color, depthTest, transparent: opacity < 1, opacity }),
      );
      l.renderOrder = order;
      l.frustumCulled = false;
      l.raycast = () => undefined;
      l.layers.disableAll();
      for (const x of layers) l.layers.enable(x);
      group.add(l);
    };
    if (style === "self") {
      line([L3D], true, 1, 997);
      line([L3D], false, 0.4, 996);
      line([L2D], false, 1, 998);
    } else {
      line([L3D, L2D], false, 0.95, 995);
    }
    this.overlay.add(group);
    this.highlights.set(key, group);
  }

  /**
   * Draws faces (polygons) as a tinted overlay with an outline, under a key:
   * selected faces in red, the face under the cursor for extrusion in yellow.
   */
  setFaceOverlay(key: string, polygons: Vec3[][], color: number, fillOpacity: number): void {
    this.removeOverlay(key);
    if (polygons.length === 0) return;
    const tris: number[] = [];
    const lines: number[] = [];
    for (const poly of polygons) {
      for (let i = 1; i < poly.length - 1; i++) tris.push(...poly[0]!, ...poly[i]!, ...poly[i + 1]!);
      for (let i = 0; i < poly.length; i++) lines.push(...poly[i]!, ...poly[(i + 1) % poly.length]!);
    }
    const group = new THREE.Group();
    const fillGeo = new THREE.BufferGeometry();
    fillGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(tris), 3));
    const fill = new THREE.Mesh(
      fillGeo,
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: fillOpacity, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    );
    fill.layers.set(L3D);
    fill.raycast = () => undefined;
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(lines), 3));
    const outline = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color, depthTest: false }));
    outline.layers.enable(L3D);
    outline.layers.enable(L2D);
    outline.renderOrder = 999;
    outline.raycast = () => undefined;
    group.add(fill, outline);
    this.overlays.set(key, group);
    this.overlay.add(group);
    this.invalidate();
  }

  /** Square handles at points (vertex, edge and face handles, clip points), fixed size on screen. */
  setHandles(key: string, points: Vec3[], color: number, selected: Vec3[] = []): void {
    this.removeOverlay(key);
    if (points.length === 0 && selected.length === 0) return;
    const group = new THREE.Group();
    const make = (pts: Vec3[], c: number, sizePx: number): void => {
      if (pts.length === 0) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pts.flat()), 3));
      const mat = new THREE.PointsMaterial({ color: c, size: sizePx, sizeAttenuation: false, depthTest: false });
      const p = new THREE.Points(geo, mat);
      p.layers.enable(L3D);
      p.layers.enable(L2D);
      p.renderOrder = 1001;
      p.raycast = () => undefined;
      group.add(p);
    };
    make(points, color, 7 * Math.min(window.devicePixelRatio, 2));
    make(selected, SELECTION_COLOR, 9 * Math.min(window.devicePixelRatio, 2));
    this.overlays.set(key, group);
    this.overlay.add(group);
    this.invalidate();
  }

  /** Line segments overlay (clip plane outline, rotate handle, scale box), under a key. */
  /** Labels the selection's size along each 2D view's axes (null hides them). */
  setDimensions(bounds: Bounds | null): void {
    this.invalidate();
    const old = this.dimensions;
    const size = (b: Bounds, i: number) => formatLength(b.max[i]! - b.min[i]!);
    if (old && bounds && [0, 1, 2].every((i) => size(old.bounds, i) === size(bounds, i))) {
      old.bounds = bounds; // same numbers: just move the tags
      return;
    }
    if (old) {
      for (const sp of [...Object.values(old.tags).flatMap((t) => [t.across, t.down]), ...old.tags3d]) {
        this.scene.remove(sp);
        sp.material.map?.dispose();
        sp.material.dispose();
      }
      this.dimensions = null;
    }
    if (!bounds) return;
    const make = (kind: View2D, axis: number): THREE.Sprite => {
      const sp = makeSprite(dimensionCanvas(size(bounds, axis)), 1);
      sp.layers.set(LAYER_2D[kind]);
      this.scene.add(sp);
      return sp;
    };
    const tag = (kind: View2D) => ({ across: make(kind, VIEW_AXES[kind].right), down: make(kind, VIEW_AXES[kind].up) });
    const make3d = (axis: number): THREE.Sprite => {
      const sp = makeSprite(dimensionCanvas(size(bounds, axis)), 1);
      sp.layers.set(L3D);
      this.scene.add(sp);
      return sp;
    };
    this.dimensions = { bounds, tags: { xy: tag("xy"), xz: tag("xz"), yz: tag("yz") }, tags3d: [make3d(0), make3d(1), make3d(2)] };
  }

  /** Places the 3D size tags on the bounds' edges nearest the camera, at a fixed on-screen size. */
  private place3DDimensions(paneHeight: number): void {
    const d = this.dimensions;
    if (!d) return;
    const b = d.bounds;
    const cam = this.camera3d.position;
    // The edges on the camera's side read best.
    const near = (i: number): number => (Math.abs(cam.getComponent(i) - b.min[i]!) < Math.abs(cam.getComponent(i) - b.max[i]!) ? b.min[i]! : b.max[i]!);
    const mid = (i: number): number => (b.min[i]! + b.max[i]!) / 2;
    const [x, y, z] = d.tags3d;
    x.position.set(mid(0), near(1), b.min[2]!);
    y.position.set(near(0), mid(1), b.min[2]!);
    z.position.set(near(0), near(1), mid(2));
    // With sizeAttenuation off, scale is in view units at distance 1.
    const perPx = (2 * Math.tan((this.camera3d.fov * Math.PI) / 360)) / Math.max(1, paneHeight);
    for (const t of d.tags3d) t.scale.set(80 * perPx, 20 * perPx, 1);
    // Only when the selection is big enough on screen for the tags not to pile up.
    const extent = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
    const dist = Math.max(1, cam.distanceTo(new THREE.Vector3(mid(0), mid(1), mid(2))));
    const onScreen = extent / dist / perPx;
    for (const t of d.tags3d) t.visible = onScreen > 140;
  }

  setLines(key: string, segments: Vec3[], color: number, dashed = false, only3d = false): void {
    this.removeOverlay(key);
    if (segments.length < 2) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(segments.flat()), 3));
    const mat = dashed
      ? new THREE.LineDashedMaterial({ color, depthTest: false, dashSize: 6, gapSize: 4 })
      : new THREE.LineBasicMaterial({ color, depthTest: false });
    const l = new THREE.LineSegments(geo, mat);
    if (dashed) l.computeLineDistances();
    l.layers.enable(L3D);
    if (!only3d) l.layers.enable(L2D);
    l.renderOrder = 1000;
    l.raycast = () => undefined;
    const group = new THREE.Group();
    group.add(l);
    this.overlays.set(key, group);
    this.overlay.add(group);
    this.invalidate();
  }

  private removeOverlay(key: string): void {
    const old = this.overlays.get(key);
    if (!old) return;
    this.overlay.remove(old);
    old.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Points) {
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      }
    });
    this.overlays.delete(key);
    this.invalidate();
  }

  /** Screen position (client pixels) of a world point in a pane, or null if behind the camera. */
  projectToScreen(kind: PaneKind, p: Vec3): [number, number] | null {
    const r = this.paneRect(kind);
    if (!r) return null;
    const cam = kind === "3d" ? this.camera3d : this.place2D(kind, r.w, r.h);
    if (kind === "3d") {
      this.camera3d.aspect = r.w / r.h;
      this.camera3d.updateProjectionMatrix();
    }
    const v = new THREE.Vector3(...p).project(cam);
    if (v.z > 1 || v.z < -1) return null;
    return [r.x + ((v.x + 1) / 2) * r.w, r.y + ((1 - v.y) / 2) * r.h];
  }

  /** Shows the box of a brush being drawn, or nothing. */
  setPreviewBox(bounds: Bounds | null): void {
    this.invalidate();
    if (this.preview) {
      this.overlay.remove(this.preview);
      this.preview.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
      this.preview = null;
    }
    if (!bounds) return;
    const size = new THREE.Vector3(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);
    const box = new THREE.BoxGeometry(size.x, size.y, size.z);
    const group = new THREE.Group();
    group.position.set(
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      (bounds.min[2] + bounds.max[2]) / 2,
    );
    const fill = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: SELECTION_COLOR, transparent: true, opacity: 0.18, depthWrite: false }));
    fill.layers.set(L3D);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: SELECTION_COLOR, depthTest: false }));
    edges.layers.enable(L3D);
    edges.layers.enable(L2D);
    edges.renderOrder = 999;
    group.add(fill, edges);
    this.preview = group;
    this.overlay.add(group);
  }

  // ---- other people ------------------------------------------------------------------

  setGhosts(peers: GhostPeer[]): void {
    this.invalidate();
    const keep = new Set(peers.map((p) => p.id));
    for (const [id, ghost] of this.ghosts) {
      if (keep.has(id)) continue;
      this.overlay.remove(ghost.group3d, ghost.group2d);
      ghost.dispose();
      this.ghosts.delete(id);
    }
    for (const peer of peers) {
      let ghost = this.ghosts.get(peer.id);
      if (ghost && (ghost.name !== peer.name || ghost.color !== peer.color)) {
        this.overlay.remove(ghost.group3d, ghost.group2d);
        ghost.dispose();
        ghost = undefined;
      }
      if (!ghost) {
        ghost = makeGhost(peer);
        this.ghosts.set(peer.id, ghost);
        this.overlay.add(ghost.group3d, ghost.group2d);
      }
      ghost.target.set(...peer.position);
      ghost.targetDir.set(...peer.direction).normalize();
    }
  }

  /** Moves ghosts toward where their people are; true while any is still moving. */
  private animateGhosts(dt: number): boolean {
    const k = 1 - Math.exp(-dt * 14);
    const up = new THREE.Vector3(0, 1, 0);
    let moving = false;
    for (const g of this.ghosts.values()) {
      if (g.group2d.position.distanceToSquared(g.target) > 0.01 || g.dir.distanceToSquared(g.targetDir) > 1e-6) moving = true;
      const eye = new THREE.Vector3(g.target.x, g.target.y, g.target.z - GHOST_EYE_OFFSET);
      g.group3d.position.lerp(eye, k);
      g.group2d.position.lerp(g.target, k);
      g.dir.lerp(g.targetDir, k).normalize();
      g.group3d.rotation.z = Math.atan2(g.dir.y, g.dir.x);
      g.beak2d.quaternion.setFromUnitVectors(up, g.dir);
      // Hide a ghost that is right on top of our own camera, so we are not inside it.
      g.group3d.visible = g.group3d.position.distanceTo(this.camera3d.position) > GHOST_HEIGHT + 24;
    }
    return moving;
  }

  // ---- framing ----------------------------------------------------------------------

  private extent(b: Bounds): number {
    return Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  }

  /** Shows all of `bounds` in every view. */
  frameBounds(bounds: Bounds | null): void {
    this.invalidate();
    if (!bounds) {
      this.camera3d.position.set(400, -400, 300);
      this.yaw = Math.atan2(400, -400);
      this.pitch = -0.5;
      this.applyLook();
      this.center2d = [0, 0, 0];
      this.zoom2d = 0.5;
      return;
    }
    const center = new THREE.Vector3(
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      (bounds.min[2] + bounds.max[2]) / 2,
    );
    const radius = Math.max(this.extent(bounds) / 2, 32);
    const dir = new THREE.Vector3(0.6, -0.8, 0.55).normalize();
    this.camera3d.position.copy(center).addScaledVector(dir, radius * 1.6);
    const look = center.clone().sub(this.camera3d.position).normalize();
    this.yaw = Math.atan2(look.y, look.x);
    this.pitch = Math.asin(look.z);
    this.applyLook();
    this.fit2D(bounds);
  }

  /** The 3D camera's position. */
  cameraPosition(): Vec3 {
    const p = this.camera3d.position;
    return [p.x, p.y, p.z];
  }

  /** Puts the 3D camera at `pos` (keeping its direction) and centers the 2D views there. */
  moveCameraTo(pos: Vec3): void {
    this.invalidate();
    this.camera3d.position.set(pos[0], pos[1], pos[2]);
    this.applyLook();
    this.center2d = [...pos];
  }

  /** Where the 3D camera is and which way it looks (yaw and pitch in radians). */
  getView(): { pos: Vec3; yaw: number; pitch: number } {
    return { pos: this.cameraPosition(), yaw: this.yaw, pitch: this.pitch };
  }

  setView(v: { pos: Vec3; yaw: number; pitch: number }): void {
    this.yaw = v.yaw;
    this.pitch = Math.max(-1.55, Math.min(1.55, v.pitch));
    this.moveCameraTo(v.pos);
  }

  /** Turns the 3D camera to look at `target`. */
  lookToward(target: Vec3): void {
    const p = this.camera3d.position;
    const d = new THREE.Vector3(target[0] - p.x, target[1] - p.y, target[2] - p.z);
    if (d.lengthSq() < 1e-6) return;
    d.normalize();
    this.yaw = Math.atan2(d.y, d.x);
    this.pitch = Math.asin(Math.max(-1, Math.min(1, d.z)));
    this.applyLook();
  }

  /** Brings `bounds` into view: the 3D camera keeps its direction; the 2D views center on it. */
  focusOn(bounds: Bounds | Vec3): void {
    this.invalidate();
    const b: Bounds = Array.isArray(bounds) ? { min: bounds, max: bounds } : bounds;
    const center = new THREE.Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
    const radius = Math.max(this.extent(b) / 2, 48);
    this.camera3d.position.copy(center).addScaledVector(this.lookDirection(), -radius * 2.4);
    this.applyLook();
    this.center2d = [center.x, center.y, center.z];
    const smallest = Math.min(...(["xy", "xz", "yz"] as const).map((k) => this.paneRect(k)).filter(Boolean).map((r) => Math.min(r!.w, r!.h)));
    if (Number.isFinite(smallest)) {
      const fitZoom = smallest / (radius * 2 * 1.6);
      if (fitZoom < this.zoom2d) this.zoom2d = fitZoom;
    }
  }

  private fit2D(bounds: Bounds): void {
    let zoom = Infinity;
    let center: Vec3 | null = null;
    for (const kind of ["xy", "xz", "yz"] as const) {
      const r = this.paneRect(kind) ?? { w: 600, h: 400 };
      const f = fit2D(kind, bounds, r.w, r.h);
      zoom = Math.min(zoom, f.zoom);
      center = f.center;
    }
    if (center) this.center2d = center;
    if (Number.isFinite(zoom)) this.zoom2d = zoom;
  }

  /** Renders one frame immediately (used by tests and screenshots). */
  /**
   * A picture of the 3D view, cropped to `w`×`h` (for public map thumbnails).
   * With `frame`, the camera looks at those bounds from above and to the side
   * for the picture, then goes back where it was.
   */
  async capture3D(w: number, h: number, frame?: Bounds): Promise<Blob | null> {
    const rect = this.rects.find((r) => r.kind === "3d");
    if (!rect) return null;
    const saved = { pos: this.camera3d.position.clone(), yaw: this.yaw, pitch: this.pitch, aspect: this.camera3d.aspect };
    if (frame) {
      const c = new THREE.Vector3((frame.min[0] + frame.max[0]) / 2, (frame.min[1] + frame.max[1]) / 2, (frame.min[2] + frame.max[2]) / 2);
      const radius = Math.max(64, Math.hypot(frame.max[0] - frame.min[0], frame.max[1] - frame.min[1], frame.max[2] - frame.min[2]) / 2);
      this.yaw = Math.PI / 4; // looking north-east
      this.pitch = -0.55;
      const fov = (this.camera3d.fov * Math.PI) / 180;
      const dist = radius / Math.sin(fov / 2) * 0.9;
      this.camera3d.position.copy(c).addScaledVector(this.lookDirection(), -dist);
      this.applyLook();
    }
    this.capturing = true;
    this.renderNow();
    this.capturing = false;
    const src = this.renderer.domElement;
    const scale = src.width / Math.max(1, this.el.clientWidth);
    // Crop the pane to the wanted aspect, around its middle.
    let sw = rect.w * scale;
    let sh = rect.h * scale;
    if (sw / sh > w / h) sw = sh * (w / h);
    else sh = sw / (w / h);
    const sx = rect.x * scale + (rect.w * scale - sw) / 2;
    const sy = rect.y * scale + (rect.h * scale - sh) / 2;
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    out.getContext("2d")!.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
    if (frame) {
      this.camera3d.position.copy(saved.pos);
      this.yaw = saved.yaw;
      this.pitch = saved.pitch;
      this.applyLook();
      this.renderNow();
    }
    const webp = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/webp", 0.82));
    if (webp && webp.type === "image/webp") return webp;
    return new Promise((resolve) => out.toBlob(resolve, "image/png"));
  }

  renderNow(): void {
    this.animateGhosts(1);
    this.render();
  }
}

/**
 * Draws the editing grid on brush faces, as TrenchBroom does in its 3D view:
 * thin world-aligned lines every grid step, faded out where they would get
 * denser than a few pixels apart.
 */
function addFaceGrid(m: THREE.Material, uniforms: { uFaceGrid: { value: number }; uFaceGridOn: { value: number } }): void {
  m.onBeforeCompile = (shader) => {
    shader.uniforms["uFaceGrid"] = uniforms.uFaceGrid;
    shader.uniforms["uFaceGridOn"] = uniforms.uFaceGridOn;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vGridPos;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGridPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vGridPos;\nuniform float uFaceGrid;\nuniform float uFaceGridOn;")
      .replace(
        "#include <dithering_fragment>",
        `#include <dithering_fragment>
        if (uFaceGridOn > 0.5) {
          vec3 c = vGridPos / uFaceGrid;
          vec3 w = fwidth(c);
          // Distance to the nearest line in pixels, per axis; flat axes (w = 0) give no line.
          vec3 d = abs(fract(c - 0.5) - 0.5) / max(w, vec3(1e-6));
          vec3 line = (1.0 - clamp(d, 0.0, 1.0)) * step(vec3(1e-6), w) * (1.0 - clamp(w * 3.0, 0.0, 1.0));
          float g = max(line.x, max(line.y, line.z));
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.92), g * 0.35);
        }`,
      );
  };
  m.customProgramCacheKey = () => "face-grid";
}
