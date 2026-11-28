import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Bounds, Vec3 } from "@gullymop/mapcore";
import type { BuiltScene } from "./meshbuild";
import type { TextureLibrary } from "./textures";

/**
 * 3D view of a built map. Quake coordinates are Z-up, so the camera up vector
 * is +Z. Mouse orbits, pans and zooms; WASD flies (Shift is faster, Q and E
 * move down and up). Also draws selection outlines and other people's ghosts.
 */

export interface PickResult {
  entityId: string;
  brushId?: string;
  /** World position of the hit. */
  point?: Vec3;
}

export interface GhostPeer {
  id: string;
  name: string;
  /** CSS color, e.g. "#ff8800". */
  color: string;
  /** Where their camera is. */
  position: Vec3;
  /** Where their camera is looking. */
  direction: Vec3;
}

interface Ghost {
  group: THREE.Group;
  name: string;
  color: string;
  target: THREE.Vector3;
  targetYaw: number;
  yaw: number;
  dispose(): void;
}

const GHOST_RADIUS = 14;
const GHOST_HEIGHT = 40;
/** The camera sits near the top of the ghost, like eyes. */
const GHOST_EYE_OFFSET = 32;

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
  // Scallop the hem.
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

function makeLabel(name: string, color: string): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 384;
  canvas.height = 72;
  const ctx = canvas.getContext("2d")!;
  ctx.font = "600 34px system-ui, sans-serif";
  const textWidth = Math.min(ctx.measureText(name).width, 330);
  const w = textWidth + 52;
  const x = (canvas.width - w) / 2;
  ctx.fillStyle = "rgba(18, 20, 26, 0.82)";
  ctx.beginPath();
  ctx.roundRect(x, 8, w, 56, 14);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x + 24, 36, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(name, x + 42, 37, 330);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({
    map: texture,
    depthTest: false,
    transparent: true,
    opacity: 0.92,
    sizeAttenuation: false,
  });
  const sprite = new THREE.Sprite(material);
  const height = 0.055;
  sprite.scale.set(height * (canvas.width / canvas.height), height, 1);
  sprite.renderOrder = 1000;
  return sprite;
}

function makeGhost(peer: GhostPeer): Ghost {
  const group = new THREE.Group();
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
  group.add(body);

  const eyeGeometry = new THREE.SphereGeometry(2.4, 12, 8);
  const eyeMaterial = new THREE.MeshBasicMaterial({ color: 0x14161c });
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeometry, eyeMaterial);
    eye.position.set(GHOST_RADIUS * 0.86, side * GHOST_RADIUS * 0.36, GHOST_HEIGHT * 0.66);
    group.add(eye);
  }

  const label = makeLabel(peer.name, peer.color);
  label.position.set(0, 0, GHOST_HEIGHT + 12);
  group.add(label);

  const target = new THREE.Vector3(peer.position[0], peer.position[1], peer.position[2] - GHOST_EYE_OFFSET);
  group.position.copy(target);
  const yaw = Math.atan2(peer.direction[1], peer.direction[0]);
  group.rotation.z = yaw;

  return {
    group,
    name: peer.name,
    color: peer.color,
    target,
    targetYaw: yaw,
    yaw,
    dispose() {
      bodyGeometry.dispose();
      bodyMaterial.dispose();
      eyeGeometry.dispose();
      eyeMaterial.dispose();
      label.material.map?.dispose();
      label.material.dispose();
    },
  };
}

export class MapViewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(70, 1, 1, 100000);
  readonly controls: OrbitControls;

  /** Called (throttled) when the camera moves, so presence can be shared. */
  onCameraChange: ((position: Vec3, direction: Vec3) => void) | undefined;

  private content = new THREE.Group();
  private overlay = new THREE.Group();
  private highlights = new Map<string, THREE.LineSegments>();
  private ghosts = new Map<string, Ghost>();
  private layerGroups = new Map<string, THREE.Group>();
  private materials: THREE.MeshLambertMaterial[] = [];
  private disposables: Array<{ dispose(): void }> = [];
  private wireframe = false;
  private cutHeight: number | null = null;
  private sceneSize = 1000;
  private keys = new Set<string>();
  private last = performance.now();
  private raycaster = new THREE.Raycaster();
  private lastSent = { time: 0, pos: new THREE.Vector3(1e9, 0, 0), dir: new THREE.Vector3() };

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x15171c);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(400, -400, 300);
    this.scene.add(this.camera);
    this.scene.add(this.content);
    this.scene.add(this.overlay);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x70707c, 1.7));
    const headlight = new THREE.DirectionalLight(0xffffff, 1.6);
    headlight.position.set(0.3, 0.2, 1);
    this.camera.add(headlight);
    this.camera.add(headlight.target);
    headlight.target.position.set(0, 0, -1);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    // Left drag orbits, middle drag pans, right drag looks around (see mouselook).
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: -1 as unknown as THREE.MOUSE,
    };
    this.setupMouselook();

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();

    window.addEventListener("keydown", (e) => {
      if (this.typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      this.keys.add(e.key.toLowerCase());
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener("blur", () => this.keys.clear());

    this.renderer.setAnimationLoop(() => this.frame());
  }

  /** Holding the right mouse button turns the camera in place, like a first-person view. */
  private setupMouselook(): void {
    const el = this.renderer.domElement;
    let look: { x: number; y: number } | null = null;
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 2) return;
      look = { x: e.clientX, y: e.clientY };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove", (e) => {
      if (!look) return;
      const dx = e.clientX - look.x;
      const dy = e.clientY - look.y;
      look = { x: e.clientX, y: e.clientY };
      const forward = new THREE.Vector3();
      this.camera.getWorldDirection(forward);
      const distance = Math.max(100, this.camera.position.distanceTo(this.controls.target));
      let yaw = Math.atan2(forward.y, forward.x) - dx * 0.0035;
      const pitch = Math.max(-1.5, Math.min(1.5, Math.asin(Math.max(-1, Math.min(1, forward.z))) - dy * 0.0035));
      yaw = ((yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      const dir = new THREE.Vector3(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch));
      this.controls.target.copy(this.camera.position).addScaledVector(dir, distance);
      this.camera.lookAt(this.controls.target);
    });
    const end = (e: PointerEvent): void => {
      if (e.button !== 2) return;
      look = null;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  }

  /** Where a screen position meets a plane through `point` with the given normal. */
  pointOnPlane(clientX: number, clientY: number, normal: Vec3, point: Vec3): Vec3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -(((clientY - rect.top) / rect.height) * 2 - 1));
    this.raycaster.setFromCamera(ndc, this.camera);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...normal), new THREE.Vector3(...point));
    const out = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(plane, out) ? [out.x, out.y, out.z] : null;
  }

  /** Direction from the camera, for building vertical drag planes. */
  cameraDirection(): Vec3 {
    const d = new THREE.Vector3();
    this.camera.getWorldDirection(d);
    return [d.x, d.y, d.z];
  }

  private typing(e: KeyboardEvent): boolean {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA");
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private frame(): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.fly(dt);
    this.controls.update();
    this.animateGhosts(dt);
    this.reportCamera(now);
    this.renderer.render(this.scene, this.camera);
  }

  private reportCamera(now: number): void {
    if (!this.onCameraChange || now - this.lastSent.time < 66) return;
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const moved = this.camera.position.distanceTo(this.lastSent.pos) > 0.5 || dir.distanceTo(this.lastSent.dir) > 0.002;
    if (!moved) return;
    this.lastSent = { time: now, pos: this.camera.position.clone(), dir };
    this.onCameraChange(
      [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      [dir.x, dir.y, dir.z],
    );
  }

  /** Forces the next camera report (e.g. right after joining a room). */
  resendCamera(): void {
    this.lastSent.pos.set(1e9, 0, 0);
  }

  private fly(dt: number): void {
    if (this.keys.size === 0) return;
    const speed = Math.max(250, this.sceneSize * 0.4) * (this.keys.has("shift") ? 3 : 1) * dt;
    const forward = new THREE.Vector3();
    this.camera.getWorldDirection(forward);
    const right = new THREE.Vector3().crossVectors(forward, this.camera.up).normalize();
    const move = new THREE.Vector3();
    if (this.keys.has("w")) move.add(forward);
    if (this.keys.has("s")) move.sub(forward);
    if (this.keys.has("d")) move.add(right);
    if (this.keys.has("a")) move.sub(right);
    if (this.keys.has("e")) move.z += 1;
    if (this.keys.has("q")) move.z -= 1;
    if (move.lengthSq() === 0) return;
    move.normalize().multiplyScalar(speed);
    this.camera.position.add(move);
    this.controls.target.add(move);
  }

  /** Replaces what is shown. `hiddenLayers` start invisible. */
  setContent(
    built: BuiltScene,
    textures: TextureLibrary,
    hiddenLayers: Set<string>,
    options: { keepCamera?: boolean } = {},
  ): void {
    this.clearContent();
    const materialFor = new Map<string, THREE.MeshLambertMaterial>();
    const material = (name: string): THREE.MeshLambertMaterial => {
      let m = materialFor.get(name);
      if (!m) {
        m = new THREE.MeshLambertMaterial({
          map: textures.get(name).texture,
          alphaTest: 0.5,
          wireframe: this.wireframe,
        });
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

    for (const [layerId, batches] of built.batches) {
      const group = groupFor(layerId);
      for (const batch of batches) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(batch.positions, 3));
        geometry.setAttribute("normal", new THREE.BufferAttribute(batch.normals, 3));
        geometry.setAttribute("uv", new THREE.BufferAttribute(batch.uvs, 2));
        this.disposables.push(geometry);
        const mesh = new THREE.Mesh(geometry, material(batch.texture));
        mesh.userData["owners"] = batch.owners;
        group.add(mesh);
      }
    }

    const edgeMaterials = new Map<string, THREE.LineBasicMaterial>();
    for (const p of built.points) {
      const size = new THREE.Vector3(
        p.size.max[0] - p.size.min[0],
        p.size.max[1] - p.size.min[1],
        p.size.max[2] - p.size.min[2],
      );
      const box = new THREE.BoxGeometry(size.x, size.y, size.z);
      const fill = new THREE.MeshBasicMaterial({
        color: new THREE.Color(p.color[0], p.color[1], p.color[2]),
        transparent: true,
        opacity: 0.55,
      });
      const mesh = new THREE.Mesh(box, fill);
      mesh.position.set(
        p.origin[0] + (p.size.min[0] + p.size.max[0]) / 2,
        p.origin[1] + (p.size.min[1] + p.size.max[1]) / 2,
        p.origin[2] + (p.size.min[2] + p.size.max[2]) / 2,
      );
      const edgeKey = p.color.join(",");
      let edgeMat = edgeMaterials.get(edgeKey);
      if (!edgeMat) {
        edgeMat = new THREE.LineBasicMaterial({ color: new THREE.Color(...p.color).lerp(new THREE.Color(1, 1, 1), 0.6) });
        edgeMaterials.set(edgeKey, edgeMat);
        this.disposables.push(edgeMat);
      }
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), edgeMat);
      edges.raycast = () => undefined;
      mesh.add(edges);
      this.disposables.push(box, fill, edges.geometry);
      mesh.userData["entityId"] = p.entityId;
      groupFor(p.layerId).add(mesh);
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
      groupFor(problem.layerId).add(marker);
    }

    this.sceneSize = built.bounds ? this.extent(built.bounds) : 1000;
    this.camera.far = Math.max(20000, this.sceneSize * 20);
    this.camera.updateProjectionMatrix();
    if (!options.keepCamera) this.frameBounds(built.bounds);
  }

  /** Removes everything from the view. */
  clear(): void {
    this.clearContent();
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
    const g = this.layerGroups.get(layerId);
    if (g) g.visible = visible;
  }

  /** Hides everything above height `z` (to look inside rooms). Null shows all. */
  setCutHeight(z: number | null): void {
    this.cutHeight = z;
    this.renderer.clippingPlanes = z === null ? [] : [new THREE.Plane(new THREE.Vector3(0, 0, -1), z)];
  }

  setWireframe(on: boolean): void {
    this.wireframe = on;
    for (const m of this.materials) m.wireframe = on;
  }

  // ---- picking and highlights ----------------------------------------------

  /** What is under a screen position, if anything. */
  pick(clientX: number, clientY: number): PickResult | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -(((clientY - rect.top) / rect.height) * 2 - 1));
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.content.children, true);
    for (const hit of hits) {
      let visible = true;
      for (let o: THREE.Object3D | null = hit.object; o; o = o.parent) if (!o.visible) visible = false;
      if (!visible) continue;
      if (this.cutHeight !== null && hit.point.z > this.cutHeight) continue;

      const owners = hit.object.userData["owners"] as Array<{ entityId: string; brushId: string }> | undefined;
      if (owners && hit.faceIndex != null) {
        const owner = owners[hit.faceIndex];
        const point: Vec3 = [hit.point.x, hit.point.y, hit.point.z];
        if (owner) return { entityId: owner.entityId, brushId: owner.brushId, point };
      }
      const entityId = hit.object.userData["entityId"] as string | undefined;
      if (entityId) return { entityId, point: [hit.point.x, hit.point.y, hit.point.z] };
    }
    return null;
  }

  /** Draws (or removes, if `segments` is empty) an outline under a key. */
  setHighlight(key: string, segments: Float32Array | null, color: number | string): void {
    let line = this.highlights.get(key);
    if (!segments || segments.length === 0) {
      if (line) {
        this.overlay.remove(line);
        line.geometry.dispose();
        (line.material as THREE.Material).dispose();
        this.highlights.delete(key);
      }
      return;
    }
    if (!line) {
      line = new THREE.LineSegments(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }),
      );
      line.renderOrder = 998;
      line.frustumCulled = false;
      line.raycast = () => undefined;
      this.overlay.add(line);
      this.highlights.set(key, line);
    }
    line.geometry.dispose();
    line.geometry = new THREE.BufferGeometry();
    line.geometry.setAttribute("position", new THREE.BufferAttribute(segments, 3));
    (line.material as THREE.LineBasicMaterial).color.set(color);
  }

  // ---- other people ----------------------------------------------------------

  /** Shows ghosts for the given people (and removes the rest). */
  setGhosts(peers: GhostPeer[]): void {
    const keep = new Set(peers.map((p) => p.id));
    for (const [id, ghost] of this.ghosts) {
      if (keep.has(id)) continue;
      this.overlay.remove(ghost.group);
      ghost.dispose();
      this.ghosts.delete(id);
    }
    for (const peer of peers) {
      let ghost = this.ghosts.get(peer.id);
      if (ghost && (ghost.name !== peer.name || ghost.color !== peer.color)) {
        this.overlay.remove(ghost.group);
        ghost.dispose();
        ghost = undefined;
      }
      if (!ghost) {
        ghost = makeGhost(peer);
        this.ghosts.set(peer.id, ghost);
        this.overlay.add(ghost.group);
      }
      ghost.target.set(peer.position[0], peer.position[1], peer.position[2] - GHOST_EYE_OFFSET);
      ghost.targetYaw = Math.atan2(peer.direction[1], peer.direction[0]);
    }
  }

  private animateGhosts(dt: number): void {
    const k = 1 - Math.exp(-dt * 14);
    for (const g of this.ghosts.values()) {
      g.group.position.lerp(g.target, k);
      let delta = g.targetYaw - g.yaw;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      g.yaw += delta * k;
      g.group.rotation.z = g.yaw;
      // Hide a ghost that is right on top of our own camera, so we are not inside it.
      g.group.visible = g.group.position.distanceTo(this.camera.position) > GHOST_HEIGHT + 24;
    }
  }

  // ---- camera ----------------------------------------------------------------

  private extent(b: Bounds): number {
    return Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  }

  frameBounds(bounds: Bounds | null): void {
    if (!bounds) {
      this.controls.target.set(0, 0, 0);
      this.camera.position.set(400, -400, 300);
      return;
    }
    const center = new THREE.Vector3(
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      (bounds.min[2] + bounds.max[2]) / 2,
    );
    const radius = Math.max(this.extent(bounds) / 2, 32);
    const dir = new THREE.Vector3(0.6, -0.8, 0.55).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, radius * 2.2);
    this.controls.update();
  }

  /** Looks at a point or box from the current direction. */
  focusOn(bounds: Bounds | Vec3): void {
    const isBounds = !Array.isArray(bounds);
    const min = isBounds ? bounds.min : bounds;
    const max = isBounds ? bounds.max : bounds;
    const center = new THREE.Vector3(
      (min[0] + max[0]) / 2,
      (min[1] + max[1]) / 2,
      (min[2] + max[2]) / 2,
    );
    const radius = Math.max(Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2, 48);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, radius * 3);
    this.controls.update();
  }

  /** The horizontal direction the camera faces, as a unit vector in the XY plane. */
  horizontalForward(): [number, number] {
    const d = new THREE.Vector3();
    this.camera.getWorldDirection(d);
    const len = Math.hypot(d.x, d.y);
    return len < 1e-6 ? [0, 1] : [d.x / len, d.y / len];
  }

  /** Renders one frame immediately (used by tests and screenshots). */
  renderNow(): void {
    this.controls.update();
    this.animateGhosts(1);
    this.renderer.render(this.scene, this.camera);
  }
}
