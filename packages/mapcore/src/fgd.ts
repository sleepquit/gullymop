import type { Vec3 } from "./types";

/**
 * Parser for FGD entity definition files (as used by TrenchBroom, Hammer,
 * J.A.C.K., FuncGodot, ...).
 *
 * Handles @BaseClass / @PointClass / @SolidClass (and other @...Class kinds),
 * class attributes such as base(), size(), color(), model(), property
 * declarations with title/default/help, `choices` and `flags` option lists,
 * `"a" + "b"` string concatenation, @Include and @mapsize. Source-engine
 * input/output declarations are accepted and ignored.
 */

export class FgdSyntaxError extends Error {
  readonly line: number;
  constructor(message: string, line: number) {
    super(`line ${line}: ${message}`);
    this.name = "FgdSyntaxError";
    this.line = line;
  }
}

export interface ClassAttribute {
  /** Lower-cased attribute name, e.g. "size", "base", "studio". */
  name: string;
  /** Raw text between the parentheses, if any. */
  args?: string;
}

export interface ChoiceOption {
  value: string;
  label: string;
  /** For `flags`: whether the flag is on by default. */
  defaultOn?: boolean;
  /** Remaining `: part` strings, e.g. a tooltip. */
  extra: string[];
}

export interface PropertyDef {
  name: string;
  /** Lower-cased type: string, integer, float, choices, flags, color255, ... */
  type: string;
  readonly: boolean;
  title?: string;
  defaultValue?: string;
  description?: string;
  /** Present for `choices` and `flags` properties. */
  options?: ChoiceOption[];
}

export interface EntityDef {
  /** Lower-cased directive without the @, e.g. "pointclass", "baseclass". */
  kind: string;
  classname: string;
  description?: string;
  attributes: ClassAttribute[];
  properties: PropertyDef[];
  /** Names listed in base(...). */
  base: string[];
  /** Bounding box from size(...). */
  size?: { min: Vec3; max: Vec3 };
  /** color(...) normalized to 0..1. */
  color?: [number, number, number];
}

export interface FgdFile {
  entities: EntityDef[];
  /** Paths from @Include directives, in order. */
  includes: string[];
  mapSize?: [number, number];
}

export function isBrushEntity(def: EntityDef): boolean {
  return def.kind === "solidclass";
}

export function isPointEntity(def: EntityDef): boolean {
  return def.kind !== "solidclass" && def.kind !== "baseclass";
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

const BARE_STOP = new Set([" ", "\t", "\r", "\n", ":", "=", "[", "]", "(", ")", ",", '"']);

class Cursor {
  i = 0;
  constructor(readonly s: string) {}

  get eof(): boolean {
    return this.i >= this.s.length;
  }

  peek(): string {
    return this.s[this.i] ?? "";
  }

  line(): number {
    let n = 1;
    for (let k = 0; k < this.i && k < this.s.length; k++) if (this.s[k] === "\n") n++;
    return n;
  }

  fail(message: string): never {
    throw new FgdSyntaxError(message, this.line());
  }

  /** Skips whitespace and `//` comments. */
  skip(): void {
    for (;;) {
      while (!this.eof && /\s/.test(this.peek())) this.i++;
      if (this.s.startsWith("//", this.i)) {
        while (!this.eof && this.peek() !== "\n") this.i++;
      } else return;
    }
  }

  expect(ch: string): void {
    this.skip();
    if (this.peek() !== ch) this.fail(`expected '${ch}' but found '${this.peek() || "end of file"}'`);
    this.i++;
  }

  /** A bare token such as an identifier or number. */
  bare(): string {
    this.skip();
    const start = this.i;
    while (!this.eof && !BARE_STOP.has(this.peek())) {
      if (this.s.startsWith("//", this.i)) break;
      this.i++;
    }
    return this.s.slice(start, this.i);
  }

  /** A quoted string, with `+` concatenation of following strings. */
  string(): string {
    this.skip();
    if (this.peek() !== '"') this.fail("expected a quoted string");
    let out = this.rawString();
    for (;;) {
      const save = this.i;
      this.skip();
      if (this.peek() === "+") {
        this.i++;
        this.skip();
        if (this.peek() !== '"') this.fail("expected a quoted string after '+'");
        out += this.rawString();
      } else {
        this.i = save;
        return out;
      }
    }
  }

  private rawString(): string {
    this.i++; // opening quote
    const start = this.i;
    while (!this.eof && this.peek() !== '"') this.i++;
    if (this.eof) this.fail("unterminated string");
    const text = this.s.slice(start, this.i);
    this.i++; // closing quote
    return text;
  }

  /** Reads `( ... )`, respecting quoted strings and nested parentheses. */
  parens(): string {
    this.skip();
    if (this.peek() !== "(") this.fail("expected '('");
    this.i++;
    const start = this.i;
    let depth = 1;
    while (!this.eof) {
      const c = this.peek();
      if (c === '"') {
        this.i++;
        while (!this.eof && this.peek() !== '"') this.i++;
      } else if (c === "(") depth++;
      else if (c === ")") {
        depth--;
        if (depth === 0) {
          const text = this.s.slice(start, this.i);
          this.i++;
          return text.trim();
        }
      }
      this.i++;
    }
    return this.fail("unterminated '('");
  }

  /** Skips a `[ ... ]` block including nested blocks and strings. */
  skipBrackets(): void {
    this.expect("[");
    let depth = 1;
    while (!this.eof && depth > 0) {
      const c = this.peek();
      if (c === '"') {
        this.i++;
        while (!this.eof && this.peek() !== '"') this.i++;
      } else if (c === "[") depth++;
      else if (c === "]") depth--;
      this.i++;
    }
    if (depth > 0) this.fail("unterminated '['");
  }
}

const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;

function numbers(text: string): number[] {
  return (text.match(NUMBER) ?? []).map(Number);
}

function interpret(def: EntityDef): void {
  for (const a of def.attributes) {
    if (a.args === undefined) continue;
    if (a.name === "base") {
      def.base.push(...a.args.split(/[\s,]+/).map((s) => s.replace(/"/g, "")).filter(Boolean));
    } else if (a.name === "size") {
      const n = numbers(a.args);
      if (n.length === 6) {
        def.size = { min: [n[0]!, n[1]!, n[2]!], max: [n[3]!, n[4]!, n[5]!] };
      }
    } else if (a.name === "color" || a.name === "colour") {
      const n = numbers(a.args);
      if (n.length === 3) {
        const float = a.args.includes(".");
        const k = float ? 1 : 1 / 255;
        def.color = [n[0]! * k, n[1]! * k, n[2]! * k];
      }
    }
  }
}

function parseOptions(c: Cursor): ChoiceOption[] {
  c.expect("[");
  const options: ChoiceOption[] = [];
  for (;;) {
    c.skip();
    if (c.peek() === "]") {
      c.i++;
      return options;
    }
    if (c.eof) c.fail("unterminated option list");
    // A quoted value may be empty ("" : "(none)"); a bare one may not.
    const quoted = c.peek() === '"';
    const value = quoted ? c.string() : c.bare();
    if (value === "" && !quoted) c.fail("expected an option value");
    const parts: string[] = [];
    c.skip();
    while (c.peek() === ":") {
      c.i++;
      c.skip();
      parts.push(c.peek() === '"' ? c.string() : c.peek() === ":" ? "" : c.bare());
      c.skip();
    }
    const option: ChoiceOption = { value, label: parts[0] ?? "", extra: parts.slice(2) };
    // Flags carry their default as `: 0` or `: 1`; choices may have a tooltip there.
    if (parts[1] === "0" || parts[1] === "1") option.defaultOn = parts[1] === "1";
    options.push(option);
  }
}

function parseProperty(c: Cursor, name: string): PropertyDef {
  const type = c.parens().toLowerCase();
  const prop: PropertyDef = { name, type, readonly: false };

  // Optional modifiers: readonly, report.
  for (;;) {
    c.skip();
    const save = c.i;
    if (!/[A-Za-z]/.test(c.peek())) break;
    const word = c.bare().toLowerCase();
    if (word === "readonly") prop.readonly = true;
    else if (word !== "report") {
      c.i = save;
      break;
    }
  }

  const parts: string[] = [];
  c.skip();
  while (c.peek() === ":") {
    c.i++;
    c.skip();
    parts.push(c.peek() === '"' ? c.string() : c.peek() === ":" ? "" : c.bare());
    c.skip();
  }
  if (parts[0] !== undefined) prop.title = parts[0];
  if (parts[1] !== undefined && parts[1] !== "") prop.defaultValue = parts[1];
  if (parts[2] !== undefined && parts[2] !== "") prop.description = parts[2];

  if (c.peek() === "=") {
    c.i++;
    prop.options = parseOptions(c);
  }
  return prop;
}

function parseClassBody(c: Cursor, def: EntityDef): void {
  c.expect("[");
  for (;;) {
    c.skip();
    if (c.peek() === "]") {
      c.i++;
      return;
    }
    if (c.eof) c.fail("unterminated class body");
    const name = c.bare();
    if (name === "") c.fail(`unexpected '${c.peek()}' in class body`);
    const lower = name.toLowerCase();

    if (lower === "input" || lower === "output") {
      // Source I/O declaration: `input name(type) : "description"`
      c.bare();
      c.skip();
      if (c.peek() === "(") c.parens();
      c.skip();
      if (c.peek() === ":") {
        c.i++;
        c.string();
      }
      continue;
    }
    c.skip();
    if (c.peek() !== "(") c.fail(`expected '(' after property name '${name}'`);
    def.properties.push(parseProperty(c, name));
  }
}

function parseClass(c: Cursor, kind: string): EntityDef {
  const attributes: ClassAttribute[] = [];
  for (;;) {
    c.skip();
    if (c.peek() === "=") break;
    const name = c.bare();
    if (name === "") c.fail(`unexpected '${c.peek() || "end of file"}' in class header`);
    c.skip();
    const attr: ClassAttribute = { name: name.toLowerCase() };
    if (c.peek() === "(") attr.args = c.parens();
    attributes.push(attr);
  }
  c.i++; // '='
  const classname = c.bare();
  if (classname === "") c.fail("expected a class name");

  const def: EntityDef = { kind, classname, attributes, properties: [], base: [] };
  c.skip();
  while (c.peek() === ":") {
    c.i++;
    c.skip();
    const text = c.string();
    if (def.description === undefined) def.description = text;
    c.skip();
  }
  parseClassBody(c, def);
  interpret(def);
  return def;
}

export function parseFgd(source: string): FgdFile {
  const c = new Cursor(source);
  const file: FgdFile = { entities: [], includes: [] };

  for (;;) {
    c.skip();
    if (c.eof) return file;
    if (c.peek() !== "@") c.fail(`expected a directive starting with '@' but found '${c.peek()}'`);
    c.i++;
    const directive = c.bare().toLowerCase();

    if (directive === "include") {
      file.includes.push(c.string());
    } else if (directive === "mapsize") {
      const n = numbers(c.parens());
      if (n.length === 2) file.mapSize = [n[0]!, n[1]!];
    } else if (directive === "autovisgroup") {
      c.skip();
      if (c.peek() === "=") c.i++;
      c.skip();
      if (c.peek() === '"') c.string();
      c.skipBrackets();
    } else if (directive.endsWith("class") || directive === "filter") {
      file.entities.push(parseClass(c, directive));
    } else {
      c.fail(`unknown directive '@${directive}'`);
    }
  }
}

// ---------------------------------------------------------------------------
// Loading includes and resolving inheritance
// ---------------------------------------------------------------------------

/** Reads a file by path. Supply this with fetch, fs, or the File System Access API. */
export type FgdReader = (path: string) => Promise<string>;

function resolvePath(fromFile: string, relative: string): string {
  if (relative.startsWith("/")) return relative.replace(/^\/+/, "");
  const parts = fromFile.split("/").slice(0, -1);
  for (const seg of relative.split(/[\\/]/)) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

/**
 * Loads an FGD and everything it @Includes. Included definitions come first;
 * a later definition of the same classname replaces an earlier one.
 */
export async function loadFgd(
  path: string,
  read: FgdReader,
  _visited: Set<string> = new Set(),
): Promise<FgdFile> {
  if (_visited.has(path)) return { entities: [], includes: [] };
  _visited.add(path);

  const file = parseFgd(await read(path));
  const merged: FgdFile = { entities: [], includes: file.includes };
  if (file.mapSize) merged.mapSize = file.mapSize;

  const byName = new Map<string, EntityDef>();
  for (const inc of file.includes) {
    const sub = await loadFgd(resolvePath(path, inc), read, _visited);
    if (sub.mapSize && !merged.mapSize) merged.mapSize = sub.mapSize;
    for (const e of sub.entities) byName.set(e.classname.toLowerCase(), e);
  }
  for (const e of file.entities) byName.set(e.classname.toLowerCase(), e);
  merged.entities = [...byName.values()];
  return merged;
}

export type EntityIndex = Map<string, EntityDef>;

export function indexEntities(entities: EntityDef[]): EntityIndex {
  const index: EntityIndex = new Map();
  for (const e of entities) index.set(e.classname.toLowerCase(), e);
  return index;
}

/**
 * Returns a definition with all base classes merged in. Properties from base
 * classes come first (in base() order); a property redefined further down
 * replaces the earlier one in place. size and color fall back to the first
 * base that defines them.
 */
export function flattenEntityDef(index: EntityIndex, classname: string): EntityDef | undefined {
  const flatten = (name: string, stack: string[]): EntityDef | undefined => {
    const def = index.get(name.toLowerCase());
    if (!def || stack.includes(name.toLowerCase())) return def ? { ...def, base: [] } : undefined;
    const nextStack = [...stack, name.toLowerCase()];

    const properties: PropertyDef[] = [];
    const put = (p: PropertyDef): void => {
      const i = properties.findIndex((q) => q.name.toLowerCase() === p.name.toLowerCase());
      if (i >= 0) properties[i] = p;
      else properties.push(p);
    };

    let size = def.size;
    let color = def.color;
    const attributes = [...def.attributes];
    for (const baseName of def.base) {
      const base = flatten(baseName, nextStack);
      if (!base) continue;
      base.properties.forEach(put);
      size ??= base.size;
      color ??= base.color;
      // Inherit attributes (such as model(...)) the class does not set itself.
      for (const a of base.attributes) if (a.name !== "base" && !attributes.some((x) => x.name === a.name)) attributes.push(a);
    }
    def.properties.forEach(put);

    const result: EntityDef = { ...def, attributes, properties, base: [] };
    if (size) result.size = size;
    if (color) result.color = color;
    return result;
  };
  return flatten(classname, []);
}
