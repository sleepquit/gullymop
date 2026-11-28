import { MapSyntaxError, tokenize, type Token, type TokenType } from "./tokenizer";
import type {
  Brush,
  Entity,
  Face,
  MapDoc,
  MapFormat,
  OpaquePrimitive,
  Primitive,
  SurfaceAttrs,
  TextureAxis,
  Vec3,
} from "./types";

export interface ParseOptions {
  /** Id generator for entities, brushes and faces. Defaults to random UUIDs. */
  idFactory?: () => string;
}

/** Primitive types we keep verbatim instead of modelling. */
const OPAQUE_PRIMITIVES = new Set(["patchDef2", "patchDef3", "brushDef", "brushDef3"]);

const defaultIdFactory = (): string => globalThis.crypto.randomUUID();

export function parseMap(source: string, options: ParseOptions = {}): MapDoc {
  const newId = options.idFactory ?? defaultIdFactory;
  const { tokens, comments } = tokenize(source);
  let pos = 0;

  const lastLine = (): number => tokens[tokens.length - 1]?.line ?? 1;

  const peek = (offset = 0): Token | undefined => tokens[pos + offset];

  const next = (): Token => {
    const t = tokens[pos++];
    if (!t) throw new MapSyntaxError("unexpected end of file", lastLine());
    return t;
  };

  const expect = (type: TokenType): Token => {
    const t = next();
    if (t.type !== type) {
      throw new MapSyntaxError(`expected '${type}' but found '${t.value}'`, t.line);
    }
    return t;
  };

  const number = (): number => {
    const t = next();
    const v = t.type === "word" ? Number(t.value) : NaN;
    if (!Number.isFinite(v)) {
      throw new MapSyntaxError(`expected a number but found '${t.value}'`, t.line);
    }
    return v;
  };

  const point = (): Vec3 => {
    expect("(");
    const p: Vec3 = [number(), number(), number()];
    expect(")");
    return p;
  };

  const axis = (): TextureAxis => {
    expect("[");
    const a: TextureAxis = { x: number(), y: number(), z: number(), offset: number() };
    expect("]");
    return a;
  };

  const face = (): Face => {
    const points: [Vec3, Vec3, Vec3] = [point(), point(), point()];
    const tex = next();
    if (tex.type !== "word" && tex.type !== "string") {
      throw new MapSyntaxError(`expected a texture name but found '${tex.value}'`, tex.line);
    }

    let uv: Face["uv"];
    let rotation: number;
    let scaleX: number;
    let scaleY: number;

    if (peek()?.type === "[") {
      const uAxis = axis();
      const vAxis = axis();
      uv = { type: "valve", uAxis, vAxis };
      rotation = number();
      scaleX = number();
      scaleY = number();
    } else {
      const offsetX = number();
      const offsetY = number();
      uv = { type: "standard", offsetX, offsetY };
      rotation = number();
      scaleX = number();
      scaleY = number();
    }

    // Optional Quake 2 style trailing attributes. After a face the next token
    // is always `(` or `}`, so any bare word here belongs to this face.
    const extra: number[] = [];
    while (peek()?.type === "word" && extra.length < 3) extra.push(number());
    let surface: SurfaceAttrs | undefined;
    if (extra.length === 3) {
      surface = { contents: extra[0]!, flags: extra[1]!, value: extra[2]! };
    } else if (extra.length !== 0) {
      throw new MapSyntaxError(
        `expected 3 trailing face attributes but found ${extra.length}`,
        tex.line,
      );
    }

    const result: Face = {
      id: newId(),
      points,
      texture: tex.value,
      uv,
      rotation,
      scaleX,
      scaleY,
    };
    if (surface) result.surface = surface;
    return result;
  };

  const primitive = (open: Token): Primitive => {
    const first = peek();
    if (first?.type === "word" && OPAQUE_PRIMITIVES.has(first.value)) {
      let depth = 1;
      let end = open.end;
      while (depth > 0) {
        const t = next();
        if (t.type === "{") depth++;
        else if (t.type === "}") {
          depth--;
          end = t.end;
        }
      }
      const opaque: OpaquePrimitive = {
        kind: "opaque",
        id: newId(),
        raw: source.slice(open.start, end),
      };
      return opaque;
    }

    const faces: Face[] = [];
    while (peek()?.type !== "}") {
      if (peek() === undefined) throw new MapSyntaxError("unexpected end of file", lastLine());
      faces.push(face());
    }
    next(); // closing brace
    const brush: Brush = { kind: "brush", id: newId(), faces };
    return brush;
  };

  const entity = (): Entity => {
    const result: Entity = { id: newId(), properties: [], primitives: [] };
    for (;;) {
      const t = next();
      if (t.type === "}") return result;
      if (t.type === "string") {
        const value = next();
        if (value.type !== "string") {
          throw new MapSyntaxError(`expected a quoted value for key "${t.value}"`, value.line);
        }
        result.properties.push([t.value, value.value]);
      } else if (t.type === "{") {
        result.primitives.push(primitive(t));
      } else {
        throw new MapSyntaxError(`unexpected '${t.value}' inside entity`, t.line);
      }
    }
  };

  // Header comments (before the first entity), as written by TrenchBroom.
  const firstTokenLine = tokens[0]?.line ?? Infinity;
  let game: string | undefined;
  let formatHeader: string | undefined;
  for (const c of comments) {
    if (c.line > firstTokenLine) break;
    const g = /^Game:\s*(.*)$/.exec(c.text);
    if (g) game = g[1]!;
    const f = /^Format:\s*(.*)$/.exec(c.text);
    if (f) formatHeader = f[1]!;
  }

  const entities: Entity[] = [];
  while (pos < tokens.length) {
    expect("{");
    entities.push(entity());
  }

  const format = detectFormat(entities, formatHeader);
  const doc: MapDoc = { format, entities };
  if (game !== undefined) doc.game = game;
  if (formatHeader !== undefined) doc.formatHeader = formatHeader;
  return doc;
}

function detectFormat(entities: Entity[], header: string | undefined): MapFormat {
  const seen = new Set<MapFormat>();
  for (const e of entities) {
    for (const p of e.primitives) {
      if (p.kind !== "brush") continue;
      for (const f of p.faces) seen.add(f.uv.type);
    }
  }
  if (seen.size > 1) {
    throw new MapSyntaxError("map mixes Standard and Valve texture mappings", 1);
  }
  const [only] = seen;
  if (only) return only;
  return header !== undefined && /valve/i.test(header) ? "valve" : "standard";
}
