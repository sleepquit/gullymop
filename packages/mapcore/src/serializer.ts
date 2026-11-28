import type { Face, MapDoc, Vec3 } from "./types";

/**
 * Formats a number the way TrenchBroom does for typical values: shortest
 * round-trippable decimal, never exponent notation.
 */
export function formatNumber(n: number): string {
  if (Object.is(n, -0)) return "-0";
  const s = String(n);
  if (!/e/i.test(s)) return s;
  const fixed = n.toFixed(12);
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
}

function quote(s: string): string {
  return `"${s.replace(/"/g, '\\"')}"`;
}

function textureName(name: string): string {
  return name === "" || /[\s"{}()[\]]/.test(name) ? quote(name) : name;
}

function point(p: Vec3): string {
  return `( ${formatNumber(p[0])} ${formatNumber(p[1])} ${formatNumber(p[2])} )`;
}

function face(f: Face): string {
  const parts = [point(f.points[0]), point(f.points[1]), point(f.points[2]), textureName(f.texture)];
  if (f.uv.type === "valve") {
    const { uAxis: u, vAxis: v } = f.uv;
    parts.push(
      `[ ${formatNumber(u.x)} ${formatNumber(u.y)} ${formatNumber(u.z)} ${formatNumber(u.offset)} ]`,
      `[ ${formatNumber(v.x)} ${formatNumber(v.y)} ${formatNumber(v.z)} ${formatNumber(v.offset)} ]`,
    );
  } else {
    parts.push(formatNumber(f.uv.offsetX), formatNumber(f.uv.offsetY));
  }
  parts.push(formatNumber(f.rotation), formatNumber(f.scaleX), formatNumber(f.scaleY));
  if (f.surface) {
    parts.push(
      formatNumber(f.surface.contents),
      formatNumber(f.surface.flags),
      formatNumber(f.surface.value),
    );
  }
  return parts.join(" ");
}

/**
 * Writes a map in the layout TrenchBroom uses (header comments, `// entity N`
 * and `// brush N` markers), so output diffs cleanly against TB-saved files.
 */
export function serializeMap(doc: MapDoc): string {
  const out: string[] = [];
  if (doc.game !== undefined) out.push(`// Game: ${doc.game}`);
  if (doc.formatHeader !== undefined) out.push(`// Format: ${doc.formatHeader}`);

  doc.entities.forEach((entity, entityIndex) => {
    out.push(`// entity ${entityIndex}`, "{");
    for (const [key, value] of entity.properties) {
      out.push(`${quote(key)} ${quote(value)}`);
    }
    entity.primitives.forEach((prim, primIndex) => {
      out.push(`// brush ${primIndex}`);
      if (prim.kind === "opaque") {
        out.push(prim.raw);
      } else {
        out.push("{");
        for (const f of prim.faces) out.push(face(f));
        out.push("}");
      }
    });
    out.push("}");
  });

  return out.join("\n") + "\n";
}
