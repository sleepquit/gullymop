import { describe, expect, it, vi } from "vitest";
vi.mock("../src/app/controller", () => ({ sendChat: () => true, setSelection: () => {}, viewer: {} }));
vi.mock("../src/app/store", () => ({}));
const { parseChatText } = await import("../src/app/chatchips");

describe("chat chips", () => {
  it("turns view and selection tokens into parts and keeps the rest as text", () => {
    expect(parseChatText("look [[view 1 2 3 0.5 -0.25]] here")).toEqual([
      { text: "look " },
      { view: { pos: [1, 2, 3], yaw: 0.5, pitch: -0.25 } },
      { text: " here" },
    ]);
    expect(parseChatText("[[select a-1,b2]]")).toEqual([{ select: ["a-1", "b2"] }]);
    // Broken tokens stay text.
    expect(parseChatText("[[view 1 2]] [[select <x>]]")).toEqual([{ text: "[[view 1 2]]" }, { text: " " }, { text: "[[select <x>]]" }]);
  });
});
