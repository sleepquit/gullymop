import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { classname, getProperty, parseMap, serializeMap, type Brush, type MapDoc } from "@gullymop/mapcore";
import {
  MapDocReader,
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
  setFaces,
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

describe("history: diff and restore", () => {
  async function setup() {
    const Y = await import("yjs");
    const api = await import("../src/index");
    const { parseMap } = await import("@gullymop/mapcore");
    const text = readFileSync(join(__dirname, "../../mapcore/test/fixtures/valve-layers.map"), "utf8");
    const doc = new Y.Doc();
    api.initDocFromMap(doc, parseMap(text));
    const checkpoint = structuredClone(api.toMapDoc(doc)); // what a stored checkpoint holds
    return { Y, api, doc, checkpoint };
  }

  it("finds nothing when nothing changed", async () => {
    const { api, doc, checkpoint } = await setup();
    expect(api.isEmptyDiff(api.diffAgainst(api.toMapDoc(doc), checkpoint))).toBe(true);
  });

  it("reports deleted, added and changed items", async () => {
    const { api, doc, checkpoint } = await setup();
    const world = checkpoint.entities[0]!;
    const brush = world.primitives[0]!;
    const point = checkpoint.entities[2]!;
    api.deleteBrushes(doc, [brush.id]);
    api.deleteEntities(doc, [point.id]);
    api.setProperty(doc, checkpoint.entities[1]!.id, "extra", "1");
    api.addEntity(doc, { id: "new-ent", properties: [["classname", "info_null"]], primitives: [] });

    const diff = api.diffAgainst(api.toMapDoc(doc), checkpoint);
    expect(diff.removed.map((e) => e.id)).toEqual([point.id]);
    expect(diff.added).toEqual([{ id: "new-ent", classname: "info_null" }]);
    const worldChange = diff.changed.find((c) => c.id === world.id)!;
    expect(worldChange.removedPrimitives.map((p) => p.id)).toEqual([brush.id]);
    expect(diff.changed.find((c) => c.id === checkpoint.entities[1]!.id)?.propsChanged).toBe(true);
  });

  it("tells who changed what since a checkpoint, and reverts one person's work", async () => {
    const { Y, api, doc, checkpoint } = await setup();
    const sv = Y.encodeStateVector(doc);
    // Two people, as two docs synced through updates.
    const mara = new Y.Doc();
    const jun = new Y.Doc();
    Y.applyUpdate(mara, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(jun, Y.encodeStateAsUpdate(doc));
    const [b0, b1] = checkpoint.entities.flatMap((e) => e.primitives);
    api.moveBrushes(mara, [b0!.id], [16, 0, 0]);
    api.moveBrushes(jun, [b1!.id], [0, 16, 0]);
    api.setProperty(jun, checkpoint.entities[1]!.id, "extra", "1");
    for (const d of [mara, jun]) Y.applyUpdate(doc, Y.encodeStateAsUpdate(d));

    const writers = api.writersSince(doc, sv);
    expect([...(writers.get(b0!.id) ?? [])]).toEqual([mara.clientID]);
    expect([...(writers.get(b1!.id) ?? [])]).toEqual([jun.clientID]);
    expect([...(writers.get(checkpoint.entities[1]!.id) ?? [])]).toEqual([jun.clientID]);
    expect(writers.has(checkpoint.entities[2]!.id)).toBe(false);

    const byJun = (id: string) => writers.get(id)?.has(jun.clientID) ?? false;
    api.restoreAll(doc, checkpoint, undefined, byJun);
    const diff = api.diffAgainst(api.toMapDoc(doc), checkpoint);
    // Only Mara's move is left.
    expect(diff.changed.flatMap((c) => c.changedPrimitives.map((p) => p.id))).toEqual([b0!.id]);
    expect(diff.changed.some((c) => c.propsChanged)).toBe(false);
  });

  it("restores one deleted brush without touching other work", async () => {
    const { api, doc, checkpoint } = await setup();
    const world = checkpoint.entities[0]!;
    const brush = world.primitives[0]!;
    api.deleteBrushes(doc, [brush.id]);
    api.setProperty(doc, checkpoint.entities[1]!.id, "extra", "kept");
    const diff = api.diffAgainst(api.toMapDoc(doc), checkpoint);
    api.restorePrimitives(doc, world.id, diff.changed.find((c) => c.id === world.id)!.removedPrimitives);
    const now = api.toMapDoc(doc);
    expect(now.entities[0]!.primitives.map((p) => p.id)).toContain(brush.id);
    expect(JSON.stringify(now.entities[0]!.primitives.find((p) => p.id === brush.id))).toBe(JSON.stringify(brush));
    expect(now.entities[1]!.properties.find(([k]) => k === "extra")?.[1]).toBe("kept");
  });

  it("reverts a moved brush and changed properties", async () => {
    const { api, doc, checkpoint } = await setup();
    const world = checkpoint.entities[0]!;
    const brush = world.primitives[0]!;
    const light = checkpoint.entities[1]!;
    api.moveBrushes(doc, [brush.id], [64, 0, 0]);
    api.setProperty(doc, light.id, "light", "1");
    const diff = api.diffAgainst(api.toMapDoc(doc), checkpoint);
    const wc = diff.changed.find((c) => c.id === world.id)!;
    expect(wc.changedPrimitives.map((p) => p.id)).toEqual([brush.id]);
    api.restorePrimitives(doc, world.id, wc.changedPrimitives);
    api.restoreProperties(doc, checkpoint.entities.find((e) => e.id === light.id)!);
    expect(api.isEmptyDiff(api.diffAgainst(api.toMapDoc(doc), checkpoint))).toBe(true);
  });

  it("restoreAll makes the map match, in a single undo step, and never removes the worldspawn", async () => {
    const { Y, api, doc, checkpoint } = await setup();
    const undo = api.createUndoManager(doc);
    const world = checkpoint.entities[0]!;
    api.deleteEntities(doc, [checkpoint.entities[2]!.id]);
    api.moveBrushes(doc, [world.primitives[0]!.id], [8, 8, 0]);
    api.addEntity(doc, { id: "junk", properties: [["classname", "info_null"]], primitives: [] });
    api.addBrush(doc, world.id, { ...structuredClone(world.primitives[0]!), id: "junk-brush" } as any);
    undo.stopCapturing();

    api.restoreAll(doc, checkpoint);
    expect(api.isEmptyDiff(api.diffAgainst(api.toMapDoc(doc), checkpoint))).toBe(true);
    expect(api.toMapDoc(doc).entities[0]!.properties.find(([k]) => k === "classname")?.[1]).toBe("worldspawn");

    undo.undo(); // one step puts the junk back
    const after = api.diffAgainst(api.toMapDoc(doc), checkpoint);
    expect(after.added.map((a) => a.id)).toContain("junk");
    void Y;
  });
});

describe("insertObjects (duplicate and paste)", () => {
  it("adds cloned brushes and entities in one undoable step, with fresh ids", async () => {
    const { cloneEntity, clonePrimitive } = await import("@gullymop/mapcore");
    const { insertObjects } = await import("../src");
    const map = createStarterMap();
    const doc = new Y.Doc();
    initDocFromMap(doc, map);
    const undo = createUndoManager(doc);
    const world = map.entities[0]!;
    const brush = world.primitives[0]!;
    const copy = clonePrimitive(brush);
    expect(copy.id).not.toBe(brush.id);
    if (copy.kind === "brush" && brush.kind === "brush") {
      expect(copy.faces.map((f) => f.id)).not.toEqual(brush.faces.map((f) => f.id));
      expect(copy.faces.map((f) => f.points)).toEqual(brush.faces.map((f) => f.points));
    }
    const entity = cloneEntity({ id: "e", properties: [["classname", "light"], ["origin", "0 0 0"]], primitives: [] });
    insertObjects(doc, { primitives: [{ entityId: world.id, primitive: copy }], entities: [entity] });
    let now = toMapDoc(doc);
    expect(now.entities[0]!.primitives.map((p) => p.id)).toContain(copy.id);
    expect(now.entities.find((e) => e.id === entity.id)).toBeTruthy();
    undo.undo();
    now = toMapDoc(doc);
    expect(now.entities[0]!.primitives.map((p) => p.id)).not.toContain(copy.id);
    expect(now.entities.find((e) => e.id === entity.id)).toBeUndefined();
  });

  it("skips primitives whose entity is gone", async () => {
    const { clonePrimitive } = await import("@gullymop/mapcore");
    const { insertObjects } = await import("../src");
    const map = createStarterMap();
    const doc = new Y.Doc();
    initDocFromMap(doc, map);
    insertObjects(doc, { primitives: [{ entityId: "nope", primitive: clonePrimitive(map.entities[0]!.primitives[0]!) }] });
    expect(serializeMap(toMapDoc(doc))).toBe(serializeMap(map));
  });
});

describe("shape edits", () => {
  it("replaces a brush in place, setFaces merges per field, swapBrushes is one undo step", async () => {
    const { clipBrush, transformBrush, about, rotationMatrix } = await import("@gullymop/mapcore");
    const { replaceBrushes, setFaces, swapBrushes } = await import("../src");
    const map = createStarterMap();
    const [a, b] = pair(map);
    const world = map.entities[0]!;
    const brush = world.primitives[0]! as Brush;
    const undo = createUndoManager(a);

    // Rotate on A while B retextures one face: both survive.
    const rotated = transformBrush(brush, about([0, 0, 0], rotationMatrix(2, 90)));
    replaceBrushes(a, [rotated]);
    setFaces(b, new Map([[brush.id, new Map([[brush.faces[0]!.id, { texture: "new_tex" }]])]]));
    sync(a, b);
    const merged = toMapDoc(a).entities[0]!.primitives[0]! as Brush;
    expect(merged.faces[0]!.texture).toBe("new_tex");
    expect(merged.faces[0]!.points).toEqual(rotated.faces[0]!.points);

    undo.stopCapturing();
    const half = clipBrush(merged, [[0, 0, -1000], [0, 0, 1000], [0, 1, 0]], "cut", "valve")!;
    const piece = { ...half, id: "piece" };
    swapBrushes(a, [merged.id], [{ entityId: world.id, primitive: piece }]);
    expect(toMapDoc(a).entities[0]!.primitives.map((p) => p.id)).toEqual(["piece"]);
    undo.undo();
    expect(toMapDoc(a).entities[0]!.primitives.map((p) => p.id)).toEqual([merged.id]);
  });
});

describe("movePrimitives", () => {
  it("moves brushes between entities as one step", () => {
    const map = createStarterMap();
    const doc = new Y.Doc();
    initDocFromMap(doc, map);
    const world = map.entities[0]!;
    const brushId = world.primitives[0]!.id;
    addEntity(doc, { id: "layer", properties: [["classname", "func_group"], ["_tb_type", "_tb_layer"], ["_tb_id", "1"]], primitives: [] });
    const undo = createUndoManager(doc);
    undo.stopCapturing();
    return import("../src").then(({ movePrimitives }) => {
      movePrimitives(doc, [brushId], "layer");
      const now = toMapDoc(doc);
      expect(now.entities[0]!.primitives).toHaveLength(0);
      expect(now.entities.find((e) => e.id === "layer")!.primitives.map((p) => p.id)).toEqual([brushId]);
      undo.undo();
      expect(toMapDoc(doc).entities[0]!.primitives.map((p) => p.id)).toEqual([brushId]);
    });
  });
});

describe("MapDocReader", () => {
  it("reads what toMapDoc reads, re-reading only changed primitives", () => {
    const doc = new Y.Doc();
    initDocFromMap(doc, load("valve-layers.map"));
    const reader = new MapDocReader(doc);
    const first = reader.read();
    expect(first).toEqual(toMapDoc(doc));
    const brushes = first.entities.flatMap((e) => e.primitives);
    expect(brushes.length).toBeGreaterThan(1);
    const [changed, ...rest] = brushes as Brush[];
    // Unchanged reads give the same objects.
    const again = reader.read().entities.flatMap((e) => e.primitives);
    again.forEach((p, i) => expect(p).toBe(brushes[i]));
    // A texture change on one face re-reads just that brush.
    setFaces(doc, new Map([[changed!.id, new Map([[changed!.faces[0]!.id, { texture: "other" }]])]]));
    const after = reader.read();
    expect(after).toEqual(toMapDoc(doc));
    const prims = after.entities.flatMap((e) => e.primitives) as Brush[];
    expect(prims[0]).not.toBe(changed);
    expect(prims[0]!.faces[0]!.texture).toBe("other");
    prims.slice(1).forEach((p, i) => expect(p).toBe(rest[i]));
    // And they are frozen, so nobody changes a shared object by accident.
    expect(Object.isFrozen(prims[1]!)).toBe(true);
  });
});

describe("compact faces", () => {
  async function load() {
    const api = await import("../src/index");
    const { parseMap } = await import("@gullymop/mapcore");
    const text = readFileSync(join(__dirname, "../../mapcore/test/fixtures/valve-layers.map"), "utf8");
    const doc = new Y.Doc();
    api.initDocFromMap(doc, parseMap(text));
    const brush = api.toMapDoc(doc).entities.flatMap((e) => e.primitives).find((p) => p.kind === "brush") as Brush;
    return { api, doc, brush };
  }

  it("stores one plain value per face", async () => {
    const { doc, brush } = await load();
    const faces = doc.getMap<Y.Map<unknown>>("primitives").get(brush.id)!.get("faces") as Y.Map<unknown>;
    expect(faces.get(brush.faces[0]!.id)).not.toBeInstanceOf(Y.Map);
  });

  it("merges retextures of different faces of one brush", async () => {
    const { api, doc, brush } = await load();
    const a = new Y.Doc();
    const b = new Y.Doc();
    Y.applyUpdate(a, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(doc));
    api.setTexture(a, brush.id, "alpha", [brush.faces[0]!.id]);
    api.setTexture(b, brush.id, "beta", [brush.faces[1]!.id]);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    for (const d of [a, b]) {
      const got = api.toMapDoc(d).entities.flatMap((e) => e.primitives).find((p) => p.id === brush.id) as Brush;
      expect(got.faces.slice(0, 2).map((f) => f.texture)).toEqual(["alpha", "beta"]);
    }
  });

  it("still reads and edits faces stored the old way (a Y.Map per face)", async () => {
    const { api, doc, brush } = await load();
    const faces = doc.getMap<Y.Map<unknown>>("primitives").get(brush.id)!.get("faces") as Y.Map<unknown>;
    doc.transact(() => {
      for (const f of brush.faces) {
        const m = new Y.Map<unknown>();
        m.set("texture", f.texture);
        m.set("uv", structuredClone(f.uv));
        m.set("rotation", f.rotation);
        m.set("scaleX", f.scaleX);
        m.set("scaleY", f.scaleY);
        faces.set(f.id, m);
      }
    });
    api.setTexture(doc, brush.id, "legacy", [brush.faces[2]!.id]);
    api.setFaces(doc, new Map([[brush.id, new Map([[brush.faces[3]!.id, { rotation: 45 }]])]]));
    const got = api.toMapDoc(doc).entities.flatMap((e) => e.primitives).find((p) => p.id === brush.id) as Brush;
    expect(got.faces[2]!.texture).toBe("legacy");
    expect(got.faces[3]!.rotation).toBe(45);
    expect(faces.get(brush.faces[2]!.id)).toBeInstanceOf(Y.Map);
    // Unchanged faces read back as they were.
    expect(got.faces[0]).toEqual(brush.faces[0]);
  });
});

describe("Quake 3 primitives in a room", () => {
  it("moves a patch by rewriting its coordinates", async () => {
    const { parsePatch } = await import("@gullymop/mapcore");
    const api = await import("../src/index");
    const text = `{\n"classname" "worldspawn"\n{\npatchDef2\n{\nbase/curve\n( 3 3 0 0 0 )\n(\n( ( 0 0 0 0 0 ) ( 0 32 0 0 0.5 ) ( 0 64 0 0 1 ) )\n( ( 32 0 32 0.5 0 ) ( 32 32 32 0.5 0.5 ) ( 32 64 32 0.5 1 ) )\n( ( 64 0 0 1 0 ) ( 64 32 0 1 0.5 ) ( 64 64 0 1 1 ) )\n)\n}\n}\n}\n`;
    const doc = new Y.Doc();
    api.initDocFromMap(doc, parseMap(text));
    const prim = api.toMapDoc(doc).entities[0]!.primitives[0]!;
    api.moveBrushes(doc, [prim.id], [8, 16, 24]);
    const after = api.toMapDoc(doc).entities[0]!.primitives[0]! as { raw: string };
    expect(parsePatch(after.raw)!.points[2]![2]!.slice(0, 3)).toEqual([72, 80, 24]);
    expect(serializeMap(api.toMapDoc(doc))).toContain("( 72 80 24 1 1 )");
  });
});
