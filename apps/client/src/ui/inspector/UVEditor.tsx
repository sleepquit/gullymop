import { faceAttributes, faceTexCoords, pointAtTexel, rotateTextureAbout } from "@gullymop/mapcore";
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { textures } from "../../app/controller";
import * as F from "../../app/faces";
import * as S from "../../app/store";

const HEIGHT = 220;
const PAD = 28;

type Mode = "move" | "rotate" | "scale" | "origin";

interface DragState {
  mode: Mode;
  snapshot: F.FaceSnapshot;
  x: number;
  y: number;
  /** Zoom is kept for the whole drag; the view still follows the face. */
  zoom: number;
  center: [number, number];
  startAngle: number;
  /** The origin (pivot) in texels when the drag began. */
  originTexel: [number, number];
}

const ORIGIN_RING = 46;

/** A full-size copy of a texture for drawing (cached by name and size). */
const imageCache = new Map<string, HTMLCanvasElement>();
function textureImage(name: string): HTMLCanvasElement | null {
  const size = textures.loadedSize(name);
  if (!size) return null;
  const key = `${name}@${size.width}x${size.height}:${size.placeholder}`;
  let c = imageCache.get(key);
  if (!c) {
    c = document.createElement("canvas");
    c.width = size.width;
    c.height = size.height;
    if (!textures.drawThumbnail(name, c)) return null;
    imageCache.set(key, c);
  }
  return c;
}

/**
 * TrenchBroom's UV editor: the first selected face drawn over its texture.
 * Drag to move the texture, Ctrl + drag to turn it, Alt + drag to scale it.
 */
export function UVEditor(): JSX.Element | null {
  void S.docTick.value;
  void S.faceSelection.value;
  void S.selection.value;
  void S.textureStats.value;
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<DragState | null>(null);
  const finishRef = useRef<(cancel: boolean) => void>(() => {});
  const targets = F.targetFaces();
  const face = targets[0];
  // The pivot for turning, as a point on the face (the face's middle until moved).
  const origin = useRef<{ key: string; point: [number, number, number] } | null>(null);
  const faceKey = face ? `${face.brushId}/${face.face.id}` : "";
  if (face && origin.current?.key !== faceKey) {
    const n = face.polygon.length;
    const c = face.polygon.reduce((a, p) => [a[0] + p[0] / n, a[1] + p[1] / n, a[2] + p[2] / n], [0, 0, 0] as [number, number, number]);
    origin.current = { key: faceKey, point: c };
  }
  const originTexel = (): [number, number] => {
    if (!face || !origin.current) return [0, 0];
    const size = textures.sizeOf(face.face.texture);
    const [s, t] = faceTexCoords(face.face, face.plane.normal, origin.current.point, size);
    return [s * size.width, t * size.height];
  };
  const locked = !S.canEdit.value;

  const view = (): { zoom: number; center: [number, number]; width: number } | null => {
    const c = canvas.current;
    if (!c || !face) return null;
    const pts = F.texelPolygon(face);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const width = c.clientWidth || 260;
    // While turning or placing the origin the view holds still; moving follows the face.
    const center: [number, number] =
      drag.current && drag.current.mode !== "move" ? drag.current.center : [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const fit = Math.min((width - 2 * PAD) / Math.max(1, Math.max(...xs) - Math.min(...xs)), (HEIGHT - 2 * PAD) / Math.max(1, Math.max(...ys) - Math.min(...ys)));
    return { zoom: drag.current?.zoom ?? Math.min(8, fit), center, width };
  };

  const draw = (): void => {
    const c = canvas.current;
    const v = view();
    if (!c || !v || !face) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(v.width * dpr);
    c.height = Math.round(HEIGHT * dpr);
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#1b2221";
    ctx.fillRect(0, 0, v.width, HEIGHT);
    const toScreen = (s: number, t: number): [number, number] => [(s - v.center[0]) * v.zoom + v.width / 2, (t - v.center[1]) * v.zoom + HEIGHT / 2];
    const size = textures.sizeOf(face.face.texture);
    const img = textureImage(face.face.texture);
    const s0 = v.center[0] - v.width / 2 / v.zoom;
    const s1 = v.center[0] + v.width / 2 / v.zoom;
    const t0 = v.center[1] - HEIGHT / 2 / v.zoom;
    const t1 = v.center[1] + HEIGHT / 2 / v.zoom;
    const tiles = (): void => {
      ctx.imageSmoothingEnabled = false;
      for (let i = Math.floor(s0 / size.width); i * size.width < s1; i++) {
        for (let j = Math.floor(t0 / size.height); j * size.height < t1; j++) {
          const [x, y] = toScreen(i * size.width, j * size.height);
          if (img) ctx.drawImage(img, x, y, size.width * v.zoom, size.height * v.zoom);
          else {
            ctx.fillStyle = (i + j) % 2 ? "#4b5a57" : "#3a4644";
            ctx.fillRect(x, y, size.width * v.zoom, size.height * v.zoom);
          }
        }
      }
    };
    tiles();
    // Dim everything outside the face.
    const pts = F.texelPolygon(face).map(([s, t]) => toScreen(s, t));
    ctx.fillStyle = "rgba(10, 14, 13, 0.6)";
    ctx.fillRect(0, 0, v.width, HEIGHT);
    ctx.save();
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.clip();
    tiles();
    ctx.restore();
    // Tile boundaries.
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = Math.floor(s0 / size.width); i * size.width < s1; i++) {
      const [x] = toScreen(i * size.width, 0);
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, HEIGHT);
    }
    for (let j = Math.floor(t0 / size.height); j * size.height < t1; j++) {
      const [, y] = toScreen(0, j * size.height);
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(v.width, Math.round(y) + 0.5);
    }
    ctx.stroke();
    // The face.
    ctx.strokeStyle = "#ffd43b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = "#ffd43b";
    for (const [x, y] of pts) ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
    // Origin (pivot) and the rotation ring with its knob.
    const [ox, oy] = toScreen(...originTexel());
    ctx.strokeStyle = "rgba(116, 192, 252, 0.7)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(ox, oy, ORIGIN_RING, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "#74c0fc";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ox - 7, oy);
    ctx.lineTo(ox + 7, oy);
    ctx.moveTo(ox, oy - 7);
    ctx.lineTo(ox, oy + 7);
    ctx.stroke();
    ctx.fillStyle = "#74c0fc";
    ctx.beginPath();
    ctx.arc(ox + ORIGIN_RING, oy, 5, 0, Math.PI * 2);
    ctx.fill();
  };

  useEffect(draw);
  useEffect(() => {
    const ro = new ResizeObserver(() => draw());
    if (canvas.current) ro.observe(canvas.current);
    return () => ro.disconnect();
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && drag.current) finishRef.current(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!face) return null;

  /** Screen position of a texel in the current view. */
  const screenOf = (v: { zoom: number; center: [number, number]; width: number }, s: number, t: number): [number, number] => [
    (s - v.center[0]) * v.zoom + v.width / 2,
    (t - v.center[1]) * v.zoom + HEIGHT / 2,
  ];
  const angleAt = (e: PointerEvent, v: { zoom: number; center: [number, number]; width: number }, about: [number, number]): number => {
    const r = canvas.current!.getBoundingClientRect();
    const [ox, oy] = screenOf(v, about[0], about[1]);
    return (Math.atan2(e.clientY - r.top - oy, e.clientX - r.left - ox) * 180) / Math.PI;
  };

  const onDown = (e: PointerEvent): void => {
    if (locked || e.button !== 0) return;
    const v = view();
    const snapshot = F.beginFaceDrag();
    if (!v || !snapshot) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const ot = originTexel();
    const r = canvas.current!.getBoundingClientRect();
    const [ox, oy] = screenOf(v, ot[0], ot[1]);
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const onOrigin = Math.hypot(px - ox, py - oy) <= 9;
    const onKnob = Math.hypot(px - (ox + ORIGIN_RING), py - oy) <= 9;
    const mode: Mode = onOrigin ? "origin" : onKnob || e.ctrlKey || e.metaKey ? "rotate" : e.altKey ? "scale" : "move";
    drag.current = { mode, snapshot, x: e.clientX, y: e.clientY, zoom: v.zoom, center: v.center, startAngle: angleAt(e, v, ot), originTexel: ot };
    e.preventDefault();
  };

  const onMove = (e: PointerEvent): void => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (d.mode === "move") {
      // The view follows the face, so the texture moves with the mouse.
      const ds = Math.round(dx / d.zoom);
      const dt = Math.round(dy / d.zoom);
      F.applyFaceDrag(d.snapshot, (a) => ({ offsetX: a.offsetX - ds, offsetY: a.offsetY - dt }));
    } else if (d.mode === "origin") {
      // Move the pivot (in texels on screen), snapping to whole texels.
      const s = Math.round(d.originTexel[0] + dx / d.zoom);
      const t = Math.round(d.originTexel[1] + dy / d.zoom);
      const first = d.snapshot[0]!;
      const p = pointAtTexel(first.face, first.plane, s, t, textures.sizeOf(first.face.texture));
      if (p && origin.current) origin.current = { key: origin.current.key, point: p };
      draw();
    } else if (d.mode === "rotate") {
      const v = view();
      if (!v) return;
      let deg = angleAt(e, v, d.originTexel) - d.startAngle;
      const snapTo = e.shiftKey ? 15 : 1;
      deg = Math.round(deg / snapTo) * snapTo;
      const pivot = origin.current?.point;
      F.applyFaceDragFaces(d.snapshot, (t) => {
        const a = faceAttributes(t.face);
        const rotation = ((((a.rotation - deg) % 360) + 540) % 360) - 180;
        // The first face turns about the origin handle, others about their own middle.
        const n = t.polygon.length;
        const own = t.polygon.reduce((acc, p) => [acc[0] + p[0] / n, acc[1] + p[1] / n, acc[2] + p[2] / n], [0, 0, 0] as [number, number, number]);
        return rotateTextureAbout(t.face, t.plane, rotation, t === d.snapshot[0] && pivot ? pivot : own, textures.sizeOf(t.face.texture));
      });
    } else {
      const fx = 2 ** (dx / 150);
      const fy = e.shiftKey ? fx : 2 ** (-dy / 150);
      const r = (v: number) => Math.round(v * 100) / 100 || (v < 0 ? -0.01 : 0.01);
      F.applyFaceDrag(d.snapshot, (a) => ({ scaleX: r(a.scaleX * fx), scaleY: r(a.scaleY * fy) }));
    }
  };

  const finish = (cancel: boolean): void => {
    if (!drag.current) return;
    drag.current = null;
    F.endFaceDrag(cancel);
  };
  finishRef.current = finish;

  return (
    <div class="uv-editor">
      <canvas
        ref={canvas}
        style={{ width: "100%", height: `${HEIGHT}px`, display: "block", cursor: locked ? "default" : "move", touchAction: "none" }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => finish(false)}
        onPointerCancel={() => finish(true)}
        aria-label="UV editor"
      />
      <div class="row wrap" style={{ marginTop: "4px" }}>
        <span class="hint grow">Drag moves · the blue knob (or Ctrl) turns about the cross (Shift 15°) · drag the cross to move it · Alt scales (Shift evenly)</span>
      </div>
      <div class="row wrap">
        <span>Justify</span>
        {(
          [
            ["left", "⇤", "Line the left edge up with a tile"],
            ["right", "⇥", "Line the right edge up with a tile"],
            ["top", "⤒", "Line the top edge up with a tile"],
            ["bottom", "⤓", "Line the bottom edge up with a tile"],
            ["center", "◎", "Center the texture on the face"],
          ] as const
        ).map(([w, label, title]) => (
          <button type="button" class="btn small" disabled={locked} title={title} onClick={() => F.justifyFaces(w)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
