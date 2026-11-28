/**
 * Checks how faithfully mapcore round-trips real maps.
 *
 *   pnpm --filter @gullymop/mapcore roundtrip path/to/level.map [more.map ...]
 *
 * For each file reports whether serialize(parse(file)) is byte-identical
 * (expected for files saved by TrenchBroom), or at least semantically
 * identical (formatting differs), or broken.
 */
import { readFileSync } from "node:fs";
import { docsEqual, parseMap, serializeMap, MapSyntaxError } from "../src";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: roundtrip <file.map> [...]");
  process.exit(2);
}

let failures = 0;
for (const file of files) {
  try {
    const text = readFileSync(file, "utf8");
    const doc = parseMap(text);
    const out = serializeMap(doc);

    let brushes = 0;
    let opaque = 0;
    let faces = 0;
    for (const e of doc.entities) {
      for (const p of e.primitives) {
        if (p.kind === "brush") {
          brushes++;
          faces += p.faces.length;
        } else opaque++;
      }
    }
    const summary = `${doc.format}, ${doc.entities.length} entities, ${brushes} brushes, ${faces} faces, ${opaque} opaque`;

    if (out === text) {
      console.log(`OK    ${file}  byte-identical  (${summary})`);
    } else if (docsEqual(doc, parseMap(out))) {
      console.log(`OK~   ${file}  semantically identical, formatting differs  (${summary})`);
    } else {
      failures++;
      console.log(`FAIL  ${file}  re-parsed output differs from original  (${summary})`);
    }
  } catch (e) {
    failures++;
    const msg = e instanceof MapSyntaxError ? e.message : String(e);
    console.log(`FAIL  ${file}  ${msg}`);
  }
}
process.exit(failures === 0 ? 0 : 1);
