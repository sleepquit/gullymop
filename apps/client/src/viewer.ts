import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Bounds, Vec3 } from "@gullymop/mapcore";
import type { BuiltScene } from "./meshbuild";
import type { TextureLibrary } from "./textures";

/**
 * Read-only 3D view of a built map. Quake coordinates are Z-up, so the camera
 * up vector is +Z. Mouse orbits, pans and zooms; WASD flies (Shift is faster,
 * Q and E move down and up).
 */
export class MapViewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(70, 1, 1, 100000);
  readonly controls: OrbitControls;

  private content = new THREE.Group();
  private layerGroups = new Map<string, THREE.Group>();
  private materials: THREE.MeshLambertMaterial[] = [];
  private disposables: Array<{ dispose(): void }> = [];
  private wireframe = false;
  private sceneSize = 1000;
  private keys = new Set<string>();
  private last = performance.now();

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x15171c);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(400, -400, 300);
    this.scene.add(this.camera);
    this.scene.add(this.content);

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

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();

    window.addEventListener("keydown", (e) => {
      if (this.typing(e)) return;
      this.keys.add(e.key.toLowerCase());
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener("blur", () => this.keys.clear());

    this.renderer.setAnimationLoop(() => this.frame());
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
    this.renderer.render(this.scene, this.camera);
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
  setContent(built: BuiltScene, textures: TextureLibrary, hiddenLayers: Set<string>): void {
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
        group.add(new THREE.Mesh(geometry, material(batch.texture)));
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
      mesh.add(edges);
      this.disposables.push(box, fill, edges.geometry);
      mesh.userData["entityIndex"] = p.entityIndex;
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
      groupFor(problem.layerId).add(marker);
    }

    this.sceneSize = built.bounds ? this.extent(built.bounds) : 1000;
    this.camera.far = Math.max(20000, this.sceneSize * 20);
    this.camera.updateProjectionMatrix();
    this.frameBounds(built.bounds);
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
    this.renderer.clippingPlanes = z === null ? [] : [new THREE.Plane(new THREE.Vector3(0, 0, -1), z)];
  }

  setWireframe(on: boolean): void {
    this.wireframe = on;
    for (const m of this.materials) m.wireframe = on;
  }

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

  /** Looks at a point from the current direction. */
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

  /** Renders one frame immediately (used by tests and screenshots). */
  renderNow(): void {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
