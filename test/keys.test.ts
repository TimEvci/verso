import { describe, expect, it } from "vitest";
import { type KeyContext, keyAction } from "../src/keys";

const key = (key: string, extra: Partial<{ code: string; altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }> = {}) => ({
  key,
  code: extra.code ?? `Key${key.toUpperCase()}`,
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  ...extra,
});

const panel: KeyContext = { open: true, inOverlay: true, inNote: false };

describe("keyboard shortcuts", () => {
  it("Alt+V opens and closes Verso from anywhere, even inside an app field", () => {
    const altV = key("√", { code: "KeyV", altKey: true });
    expect(keyAction(altV, { open: false, inOverlay: false, inNote: false })).toEqual({ type: "toggle" });
    expect(keyAction(altV, { open: true, inOverlay: false, inNote: false })).toEqual({ type: "toggle" });
  });

  it("does nothing while Verso is closed", () => {
    expect(keyAction(key("p"), { open: false, inOverlay: false, inNote: false })).toBeUndefined();
  });

  it("never takes letters typed in the app", () => {
    expect(keyAction(key("p"), { open: true, inOverlay: false, inNote: false })).toBeUndefined();
    expect(keyAction(key("j"), { open: true, inOverlay: false, inNote: false })).toBeUndefined();
  });

  it.each([
    ["j", { type: "next" }],
    ["ArrowDown", { type: "next" }],
    ["k", { type: "prev" }],
    ["p", { type: "vote", vote: "pass" }],
    ["f", { type: "vote", vote: "fail" }],
    ["s", { type: "vote", vote: "skip" }],
    ["r", { type: "setup" }],
    ["a", { type: "action" }],
    ["o", { type: "open" }],
    ["c", { type: "copy" }],
    ["e", { type: "save" }],
    ["?", { type: "help" }],
    ["Escape", { type: "close" }],
    ["3", { type: "jump", index: 2 }],
    ["l", { type: "details" }],
    ["ArrowRight", { type: "details" }],
  ])("%s in the panel", (pressed, action) => {
    expect(keyAction(key(pressed), panel)).toEqual(action);
  });

  it("leaves browser shortcuts alone", () => {
    expect(keyAction(key("c", { metaKey: true }), panel)).toBeUndefined();
    expect(keyAction(key("r", { ctrlKey: true }), panel)).toBeUndefined();
  });

  it("in the note, letters type text, Escape leaves it, and Cmd+Enter fails the check", () => {
    const note = { ...panel, inNote: true };
    expect(keyAction(key("p"), note)).toBeUndefined();
    expect(keyAction(key("Escape"), note)).toEqual({ type: "leaveNote" });
    expect(keyAction(key("Enter", { metaKey: true }), note)).toEqual({ type: "submitNote" });
    expect(keyAction(key("Enter", { ctrlKey: true }), note)).toEqual({ type: "submitNote" });
  });

  describe("when singleKeyShortcuts is false", () => {
    const disabled: KeyContext = { ...panel, singleKeyShortcuts: false };

    it.each(["j", "k", "l", "p", "f", "s", "r", "a", "o", "c", "e", "?", "J", "P", "1", "2", "3", "4", "5", "6", "7", "8", "9"])(
      "ignores printable single-character key %s",
      (pressed) => {
        expect(keyAction(key(pressed), disabled)).toBeUndefined();
      },
    );

    it.each([
      ["ArrowDown", { type: "next" }],
      ["ArrowUp", { type: "prev" }],
      ["ArrowRight", { type: "details" }],
      ["Escape", { type: "close" }],
    ])("keeps non-printable key %s active", (pressed, action) => {
      expect(keyAction(key(pressed), disabled)).toEqual(action);
    });

    it("keeps Alt+V and note shortcuts active", () => {
      const altV = key("√", { code: "KeyV", altKey: true });
      expect(keyAction(altV, { open: false, inOverlay: false, inNote: false, singleKeyShortcuts: false })).toEqual({ type: "toggle" });
      expect(keyAction(altV, disabled)).toEqual({ type: "toggle" });

      const note = { ...disabled, inNote: true };
      expect(keyAction(key("Escape"), note)).toEqual({ type: "leaveNote" });
      expect(keyAction(key("Enter", { metaKey: true }), note)).toEqual({ type: "submitNote" });
      expect(keyAction(key("Enter", { ctrlKey: true }), note)).toEqual({ type: "submitNote" });
    });

    it("allows printable shortcuts again when singleKeyShortcuts is true", () => {
      const enabled: KeyContext = { ...panel, singleKeyShortcuts: true };
      expect(keyAction(key("p"), enabled)).toEqual({ type: "vote", vote: "pass" });
      expect(keyAction(key("?"), enabled)).toEqual({ type: "help" });
      expect(keyAction(key("3"), enabled)).toEqual({ type: "jump", index: 2 });
    });
  });
});
