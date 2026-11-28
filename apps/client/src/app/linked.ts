// Keeps linked groups in sync (see ../linked.ts). After each local edit:
// - a linked group whose contents all moved together (one affine map) was
//   transformed as a whole: its "_tb_transformation" follows;
// - otherwise its contents were edited: they are copied into its siblings.
// The copies are part of the same undo step. Remote edits are only recorded
// (the person who made them already synced).
import { LOCAL_ORIGIN, deleteBrushes, deleteEntities, insertObjects, removeProperty, setProperty } from "@gullymop/doc";
import { getProperty, type Entity, type MapDoc, type Vec3 } from "@gullymop/mapcore";
import {
  LINK_KEY,
  TRANSFORM_KEY,
  carryContents,
  compose,
  contentPoints,
  contentsOf,
  formatTransform,
  isGroup,
  isIdentity,
  linkIdOf,
  parseTransform,
  samePoints,
  solveAffine,
  structureKey,
  translation,
} from "../linked";
import { nextTbId, duplicateObjects } from "../objects";
import { isContainerEntity } from "../selection";
import { highlightHooks, setSelection } from "./controller";
import { editable, step } from "./edit";
import * as S from "./store";
import type { Session } from "../session";

interface Snapshot {
  points: Vec3[];
  key: string;
  transform: string;
}

let snapshots = new Map<string, Snapshot>();
let lastDoc: MapDoc | undefined;
let attached: Session | undefined;
let localDirty = false;

function snapshotOf(doc: MapDoc, g: Entity): Snapshot {
  const c = contentsOf(doc, g);
  return { points: contentPoints(c), key: structureKey(c), transform: getProperty(g, TRANSFORM_KEY) ?? "" };
}

function attach(session: Session | undefined): void {
  if (session === attached) return;
  attached = session;
  snapshots = new Map();
  lastDoc = undefined;
  session?.doc.on("afterTransaction", (tr: { local: boolean }) => {
    if (tr.local) localDirty = true;
  });
}

/** Runs after each rebuild of the view. */
export function syncLinkedGroups(): void {
  const session = S.session.value;
  attach(session);
  const doc = S.currentDoc.value;
  if (!session || !doc || doc === lastDoc) return;
  lastDoc = doc;
  const groups = doc.entities.filter((e) => linkIdOf(e));
  const next = new Map<string, Snapshot>();
  for (const g of groups) next.set(g.id, snapshotOf(doc, g));

  if (localDirty && S.canEdit.value) {
    localDirty = false;
    const writes: Array<(y: import("yjs").Doc) => void> = [];
    const bySet = new Map<string, Entity[]>();
    for (const g of groups) {
      const id = linkIdOf(g)!;
      bySet.set(id, [...(bySet.get(id) ?? []), g]);
    }
    let tbId = nextTbId(doc);
    for (const members of bySet.values()) {
      for (const g of members) {
        const before = snapshots.get(g.id);
        const now = next.get(g.id)!;
        if (!before || (before.key === now.key && samePoints(before.points, now.points))) continue;
        // Undo, redo or a collaborator already moved its placement along with it.
        if (before.transform !== now.transform) continue;
        // Inside an open group everything is a content edit; a closed group can only
        // have been moved, turned or scaled as a whole (or changed by a tool on its brushes).
        if (before.key === now.key && !isContainerEntity(doc, g.id)) {
          const a = solveAffine(before.points, now.points);
          if (a && !isIdentity(a)) {
            // Moved, turned or scaled as a whole: only its placement changes.
            const t = formatTransform(compose(a, parseTransform(getProperty(g, TRANSFORM_KEY))));
            writes.push((y) => (t ? setProperty(y, g.id, TRANSFORM_KEY, t, { origin: LOCAL_ORIGIN }) : removeProperty(y, g.id, TRANSFORM_KEY, { origin: LOCAL_ORIGIN })));
            now.transform = t ?? "";
            continue;
          }
        }
        // Its contents changed: copy them into every sibling.
        const source = contentsOf(doc, g);
        const sourceT = parseTransform(getProperty(g, TRANSFORM_KEY));
        for (const s of members) {
          if (s === g) continue;
          const carried = carryContents(source, getProperty(g, "_tb_id") ?? "", sourceT, getProperty(s, "_tb_id") ?? "", parseTransform(getProperty(s, TRANSFORM_KEY)), tbId);
          if (!carried) continue;
          tbId = carried.nextTbId;
          const fresh = { primitives: carried.primitives, entities: carried.entities };
          const expected: Snapshot = { points: contentPoints(fresh), key: structureKey(fresh), transform: getProperty(s, TRANSFORM_KEY) ?? "" };
          const current = next.get(s.id)!;
          next.set(s.id, expected);
          if (current.key === expected.key && samePoints(current.points, expected.points)) continue;
          const old = contentsOf(doc, s);
          writes.push((y) => {
            deleteBrushes(y, old.primitives.map((p) => p.id), { origin: LOCAL_ORIGIN });
            deleteEntities(y, old.entities.map((e) => e.id), { origin: LOCAL_ORIGIN });
            insertObjects(y, { primitives: carried.primitives.map((primitive) => ({ entityId: s.id, primitive })), entities: carried.entities }, { origin: LOCAL_ORIGIN });
          });
        }
        break; // one edited group per set is the source
      }
    }
    if (writes.length) session.doc.transact(() => writes.forEach((w) => w(session.doc)), LOCAL_ORIGIN);
  }
  localDirty = false;
  snapshots = next;
}

highlightHooks.push(syncLinkedGroups);

// ---- commands -----------------------------------------------------------------------------------

function selectedGroups(): Entity[] {
  const doc = S.currentDoc.value;
  if (!doc) return [];
  return doc.entities.filter((e) => S.selection.value.entities.has(e.id) && isGroup(e));
}

/** Edit › Create Linked Duplicate (Ctrl+Shift+D): a copy of the selected group, linked to it. */
export function createLinkedDuplicate(): void {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  const groups = selectedGroups();
  if (!session || !doc || !editable()) return;
  if (groups.length !== 1 || S.selection.value.entities.size + S.selection.value.brushes.size !== 1) {
    S.notify("info", "Select one group to make a linked duplicate of it.");
    return;
  }
  const g = groups[0]!;
  const linkId = linkIdOf(g) ?? globalThis.crypto.randomUUID();
  const offset: Vec3 = [step(), step(), 0];
  const copy = duplicateObjects(doc, S.selection.value, offset, true);
  // The copy of the group itself (its members point at it; it points where the original does).
  const top = copy.entities.find((e) => isGroup(e) && getProperty(e, "_tb_group") === getProperty(g, "_tb_group"));
  if (!top) return;
  session.undo.stopCapturing();
  session.doc.transact(() => {
    if (!linkIdOf(g)) setProperty(session.doc, g.id, LINK_KEY, linkId, { origin: LOCAL_ORIGIN });
    const props = top.properties.filter(([k]) => k !== LINK_KEY && k !== TRANSFORM_KEY);
    props.push([LINK_KEY, linkId]);
    const t = formatTransform(compose(translation(offset), parseTransform(getProperty(g, TRANSFORM_KEY))));
    if (t) props.push([TRANSFORM_KEY, t]);
    insertObjects(session.doc, { primitives: copy.primitives, entities: copy.entities.map((e) => (e === top ? { ...e, properties: props } : e)) }, { origin: LOCAL_ORIGIN });
  }, LOCAL_ORIGIN);
  session.undo.stopCapturing();
  setSelection({ entities: new Set([top.id]), brushes: new Set() });
}

/** Edit › Select Linked Groups: every group linked to the selected ones. */
export function selectLinkedGroups(): void {
  const doc = S.currentDoc.value;
  const ids = new Set(selectedGroups().map(linkIdOf).filter((x): x is string => !!x));
  if (!doc || ids.size === 0) {
    S.notify("info", "Select a linked group first.");
    return;
  }
  setSelection({ entities: new Set(doc.entities.filter((e) => ids.has(linkIdOf(e) ?? "")).map((e) => e.id)), brushes: new Set() });
}

/**
 * Edit › Separate Linked Groups: the selected groups leave their set. Several
 * selected from one set stay linked to each other; a group left alone in a set
 * becomes a plain group.
 */
export function separateLinkedGroups(): void {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  const picked = selectedGroups().filter((g) => linkIdOf(g));
  if (!session || !doc || !editable() || picked.length === 0) {
    if (picked.length === 0) S.notify("info", "Select linked groups to separate.");
    return;
  }
  const pickedIds = new Set(picked.map((g) => g.id));
  session.undo.stopCapturing();
  session.doc.transact(() => {
    const sets = new Map<string, Entity[]>();
    for (const g of picked) sets.set(linkIdOf(g)!, [...(sets.get(linkIdOf(g)!) ?? []), g]);
    for (const [linkId, chosen] of sets) {
      const rest = doc.entities.filter((e) => linkIdOf(e) === linkId && !pickedIds.has(e.id));
      const unlink = (list: Entity[]) => {
        for (const e of list) {
          removeProperty(session.doc, e.id, LINK_KEY, { origin: LOCAL_ORIGIN });
          removeProperty(session.doc, e.id, TRANSFORM_KEY, { origin: LOCAL_ORIGIN });
        }
      };
      if (chosen.length === 1) unlink(chosen);
      else {
        const fresh = globalThis.crypto.randomUUID();
        for (const e of chosen) setProperty(session.doc, e.id, LINK_KEY, fresh, { origin: LOCAL_ORIGIN });
      }
      if (rest.length === 1) unlink(rest);
    }
  }, LOCAL_ORIGIN);
  session.undo.stopCapturing();
  S.notify("info", picked.length === 1 ? "The group is no longer linked." : "Separated the selected linked groups.");
}
