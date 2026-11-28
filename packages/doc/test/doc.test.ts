import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { classname, getProperty, parseMap, serializeMap, type Brush, type MapDoc } from "@gullymop/mapcore";
import {
  LOCAL_ORIGIN,
  addBrush,
  addEntity,
  createStarterMap,
  createUndoManager,
  deleteBrushes,
  deleteEntities,
  entityOfBrush,
  initDocFromMap,
  moveBrushes,
  moveEntities,
  removeProperty,
  setProperty,
  setTexture,
  toMapDoc,
} from "../src";

const fixtureDir = join(__dirname, "..", "..", "mapcore", "test", "fixtures");
const fixtures = readdirSync(fixtureDir).filter((f) => f.endsWith(".map"));
const load = (name: string): MapDoc => parseMap(readFileSync(join(fixtureDir, name), "utf8"));

/** Two replicas that start identical. */
function pair(map: MapDoc): [Y.Doc, Y.Doc] {
  const a = new Y.Doc();
  initDocFromMap(a, map);
  const b = new Y.Doc();
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  return [a, b];
}

/** Delivers everything each side has to the other (as after reconnecting). */
function sync(a: Y.Doc, b: Y.Doc): void {
  const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, ua, "remote");
  Y.applyUpdate(a, ub, "remote");
}

const firstBrush = (map: MapDoc, entityIndex = 0): Brush => {
  const p = map.entities[entityIndex]!.primitives[0]!;
  if (p.kind !== "brush") throw new Error("expected brush");
  return p;
};

describe("conversion", () => {
  for (const name of fixtures) {
    it(`${name} survives MapDoc -> Y.Doc -> MapDoc exactly`, () => {
      const map = load(name);
      const doc = new Y.Doc();
      initDocFromMap(doc, map);
      const back = toMapDoc(doc);
      expect(back).toEqual(map); // including ids
      expect(serializeMap(back)).toBe(readFileSync(join(fixtureDir, name), "utf8"));
    });
  }

  it("does not let callers mutate shared state through what they read", () => {
    const [a] = pair(load("valve-layers.map"));
    const snapshot = toMapDoc(a);
    firstBrush(snapshot).faces[0]!.points[0][0] = 99999;
    firstBrush(snapshot).faces[0]!.uv = { type: "standard", offsetX: 1, offsetY: 1 };
    expect(firstBrush(toMapDoc(a)).faces[0]!.points[0][0]).toBe(-64);
  });
});

describe("operations", () => {
  it("moveBrushes moves geometry and adjusts texture-locked offsets", () => {
    const [a] = pair(load("valve-layers.map"));
    const before = firstBrush(toMapDoc(a));
    moveBrushes(a, [before.id], [16, 0, 8]);
    const after = firstBrush(toMapDoc(a));
    expect(after.faces[0]!.points[0]).toEqual([-48, -64, -8]);
    // -x face: uAxis [0 -1 0], vAxis [0 0 -1]; moving +16 x leaves u alone, +8 z shifts v offset by +8
    const uv = after.faces[0]!.uv;
    if (uv.type !== "valve") throw new Error("expected valve");
    expect(uv.uAxis.offset).toBeCloseTo(0);
    expect(uv.vAxis.offset).toBeCloseTo(8);
  });

  it("moveEntities moves a point entity's origin and a brush entity's brushes", () => {
    const map = load("valve-layers.map");
    const [a] = pair(map);
    const start = map.entities[2]!;
    const group = map.entities[3]!;
    moveEntities(a, [start.id, group.id], [8, 16, 0]);
    const now = toMapDoc(a);
    expect(getProperty(now.entities[2]!, "origin")).toBe("8 16 24");
    expect((now.entities[3]!.primitives[0] as Brush).faces[0]!.points[0]).toEqual([136, -48, -16]);
  });

  it("setProperty keeps order, adds new keys at the end, removeProperty removes", () => {
    const map = load("standard-basic.map");
    const [a] = pair(map);
    const light = map.entities[1]!;
    setProperty(a, light.id, "light", "500");
    setProperty(a, light.id, "style", "2");
    expect(toMapDoc(a).entities[1]!.properties.map(([k]) => k)).toEqual(["classname", "origin", "light", "_note", "style"]);
    expect(getProperty(toMapDoc(a).entities[1]!, "light")).toBe("500");
    removeProperty(a, light.id, "_note");
    expect(getProperty(toMapDoc(a).entities[1]!, "_note")).toBeUndefined();
  });

  it("setTexture changes the given faces only", () => {
    const [a] = pair(load("valve-layers.map"));
    const brush = firstBrush(toMapDoc(a));
    setTexture(a, brush.id, "new_tex", [brush.faces[0]!.id]);
    const faces = firstBrush(toMapDoc(a)).faces;
    expect(faces[0]!.texture).toBe("new_tex");
    expect(faces[1]!.texture).toBe(brush.faces[1]!.texture);
  });

  it("addBrush, addEntity and deletes work and clean up", () => {
    const map = createStarterMap();
    const doc = new Y.Doc();
    initDocFromMap(doc, map);
    const world = map.entities[0]!;
    const extra = createStarterMap().entities[0]!.primitives[0] as Brush;
    addBrush(doc, world.id, extra);
    expect(toMapDoc(doc).entities[0]!.primitives).toHaveLength(2);
    expect(entityOfBrush(doc, extra.id)).toBe(world.id);

    deleteBrushes(doc, [extra.id]);
    expect(toMapDoc(doc).entities[0]!.primitives).toHaveLength(1);
    expect(entityOfBrush(doc, extra.id)).toBeUndefined();

    addEntity(doc, { id: "light1", properties: [["classname", "light"], ["origin", "0 0 64"]], primitives: [] });
    expect(toMapDoc(doc).entities.map(classname)).toEqual(["worldspawn", "info_player_start", "light"]);
    deleteEntities(doc, ["light1", world.id]); // worldspawn is protected
    expect(toMapDoc(doc).entities.map(classname)).toEqual(["worldspawn", "info_player_start"]);
  });
});

describe("merging concurrent edits", () => {
  it("different property keys on the same entity both survive", () => {
    const map = load("standard-basic.map");
    const [a, b] = pair(map);
    const id = map.entities[1]!.id;
    setProperty(a, id, "light", "999");
    setProperty(b, id, "angle", "45");
    sync(a, b);
    for (const doc of [a, b]) {
      const e = toMapDoc(doc).entities[1]!;
      expect(getProperty(e, "light")).toBe("999");
      expect(getProperty(e, "angle")).toBe("45");
    }
    expect(toMapDoc(a)).toEqual(toMapDoc(b));
  });

  it("the same key converges to one value on both sides", () => {
    const map = load("standard-basic.map");
    const [a, b] = pair(map);
    const id = map.entities[1]!.id;
    setProperty(a, id, "light", "111");
    setProperty(b, id, "light", "222");
    sync(a, b);
    expect(getProperty(toMapDoc(a).entities[1]!, "light")).toBe(getProperty(toMapDoc(b).entities[1]!, "light"));
  });

  it("a move and a retexture of the same brush both survive", () => {
    const map = load("valve-layers.map");
    const [a, b] = pair(map);
    const brush = firstBrush(map);
    moveBrushes(a, [brush.id], [32, 0, 0]);
    setTexture(b, brush.id, "painted");
    sync(a, b);
    for (const doc of [a, b]) {
      const merged = firstBrush(toMapDoc(doc));
      expect(merged.faces[0]!.points[0][0]).toBe(-32); // moved
      expect(merged.faces.every((f) => f.texture === "painted")).toBe(true); // retextured
    }
    expect(toMapDoc(a)).toEqual(toMapDoc(b));
  });

  it("moving two different brushes concurrently keeps both moves", () => {
    const map = load("valve-layers.map");
    const [a, b] = pair(map);
    const b1 = firstBrush(map, 0);
    const b2 = firstBrush(map, 3);
    moveBrushes(a, [b1.id], [0, 0, 64]);
    moveBrushes(b, [b2.id], [0, 0, -64]);
    sync(a, b);
    const merged = toMapDoc(a);
    expect(firstBrush(merged, 0).faces[0]!.points[0][2]).toBe(48);
    expect(firstBrush(merged, 3).faces[0]!.points[0][2]).toBe(-80);
    expect(merged).toEqual(toMapDoc(b));
  });

  it("deleting beats a concurrent edit, and nothing breaks", () => {
    const map = load("standard-basic.map");
    const [a, b] = pair(map);
    const id = map.entities[1]!.id;
    deleteEntities(a, [id]);
    setProperty(b, id, "light", "1");
    moveEntities(b, [id], [8, 0, 0]);
    sync(a, b);
    for (const doc of [a, b]) expect(toMapDoc(doc).entities.map(classname)).toEqual(["worldspawn"]);
  });

  it("concurrent additions of entities both appear in the same order everywhere", () => {
    const map = createStarterMap();
    const [a, b] = pair(map);
    addEntity(a, { id: "from-a", properties: [["classname", "light"]], primitives: [] });
    addEntity(b, { id: "from-b", properties: [["classname", "light"]], primitives: [] });
    sync(a, b);
    const idsA = toMapDoc(a).entities.map((e) => e.id);
    expect(idsA).toContain("from-a");
    expect(idsA).toContain("from-b");
    expect(idsA).toEqual(toMapDoc(b).entities.map((e) => e.id));
  });
});

describe("per-user undo", () => {
  it("undoes only this user's edits, not other people's", () => {
    const map = load("valve-layers.map");
    const [a, b] = pair(map);
    const undoA = createUndoManager(a);
    const b1 = firstBrush(map, 0);
    const b2 = firstBrush(map, 3);

    moveBrushes(a, [b1.id], [0, 0, 64]);
    moveBrushes(b, [b2.id], [0, 0, 64]);
    sync(a, b);
    expect(firstBrush(toMapDoc(a), 0).faces[0]!.points[0][2]).toBe(48);
    expect(firstBrush(toMapDoc(a), 3).faces[0]!.points[0][2]).toBe(48);

    undoA.undo();
    sync(a, b);
    expect(firstBrush(toMapDoc(a), 0).faces[0]!.points[0][2]).toBe(-16); // A's move undone
    expect(firstBrush(toMapDoc(a), 3).faces[0]!.points[0][2]).toBe(48); // B's move stays
    expect(toMapDoc(a)).toEqual(toMapDoc(b));

    undoA.redo();
    expect(firstBrush(toMapDoc(a), 0).faces[0]!.points[0][2]).toBe(48);
  });

  it("does not track edits made with another origin", () => {
    const [a] = pair(load("valve-layers.map"));
    const undo = createUndoManager(a);
    moveBrushes(a, [firstBrush(toMapDoc(a)).id], [8, 0, 0], { origin: "server" });
    expect(undo.undoStack.length).toBe(0);
    moveBrushes(a, [firstBrush(toMapDoc(a)).id], [8, 0, 0]);
    expect(undo.undoStack.length).toBe(1);
    expect(LOCAL_ORIGIN).toBe("local");
  });
});

describe("texture manifest", () => {
  const entry = { hash: "a".repeat(64), ext: "png", bytes: 10, by: "Ann", at: 1 };

  it("syncs between documents, and a replacement wins everywhere", async () => {
    const Y = await import("yjs");
    const { setTextureEntry, textureManifest, observeTextures } = await import("../src/index");
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.on("update", (u: Uint8Array) => Y.applyUpdate(b, u));
    b.on("update", (u: Uint8Array) => Y.applyUpdate(a, u));
    let seen = 0;
    observeTextures(b, () => seen++);

    setTextureEntry(a, "signs/store", entry);
    expect(textureManifest(b).get("signs/store")).toEqual(entry);
    setTextureEntry(b, "signs/store", { ...entry, hash: "b".repeat(64), by: "Bo" });
    expect(textureManifest(a).get("signs/store")?.hash).toBe("b".repeat(64));
    expect(seen).toBe(2);
  });

  it("does not leak into the map document", async () => {
    const Y = await import("yjs");
    const { setTextureEntry, toMapDoc, initDocFromMap, createStarterMap } = await import("../src/index");
    const doc = new Y.Doc();
    initDocFromMap(doc, createStarterMap());
    const before = toMapDoc(doc);
    setTextureEntry(doc, "x", entry);
    expect(toMapDoc(doc)).toEqual(before);
  });
});
