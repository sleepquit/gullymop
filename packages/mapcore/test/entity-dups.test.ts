import { describe, expect, it } from "vitest";
import { describeDuplicateKeys, duplicateKeys, parseMap, serializeMap } from "../src";

describe("duplicate keys", () => {
  const text = '{\n"classname" "worldspawn"\n}\n{\n"classname" "light"\n"light" "200"\n"light" "300"\n"origin" "0 0 0"\n}\n';
  it("keeps them when parsing and writing", () => {
    const doc = parseMap(text);
    expect(duplicateKeys(doc.entities[1]!)).toEqual(["light"]);
    expect(serializeMap(doc).match(/"light" "/g)?.length).toBe(2);
  });
  it("describes them", () => {
    expect(describeDuplicateKeys(parseMap(text))).toMatch(/#1 light \(light\)/);
    expect(describeDuplicateKeys(parseMap('{\n"classname" "worldspawn"\n}\n'))).toBeNull();
  });
});
