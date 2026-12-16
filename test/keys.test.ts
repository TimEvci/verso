import { describe, expect, it } from "vitest";
import { type KeyContext, keyAction } from "../src/keys";

const key = (
  key: string,
  extra: Partial<{ code: string; altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }> = {},
) => ({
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
    expect(keyAction(key("Enter"), note)).toBeUndefined();
    expect(keyAction(key("Enter", { metaKey: true }), note)).toEqual({ type: "submitNote" });
    expect(keyAction(key("Enter", { ctrlKey: true }), note)).toEqual({ type: "submitNote" });
  });

  describe("when singleKeyShortcuts is false", () => {
    const disabled: KeyContext = { ...panel, singleKeyShortcuts: false };

    it.each([
      "j",
      "k",
      "l",
      "p",
      "f",
      "s",
      "r",
      "a",
      "o",
      "c",
      "e",
      "?",
      "J",
      "P",
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
    ])("ignores printable single-character key %s", (pressed) => {
      expect(keyAction(key(pressed), disabled)).toBeUndefined();
    });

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
      expect(keyAction(altV, { open: false, inOverlay: false, inNote: false, singleKeyShortcuts: false })).toEqual({
        type: "toggle",
      });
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

  it("in help, ignores arrow and check shortcuts so native scrolling works, while keeping ?, Escape, and Alt+V", () => {
    const help: KeyContext = { ...panel, inHelp: true };
    for (const pressed of [
      "ArrowDown",
      "ArrowUp",
      "ArrowRight",
      "PageDown",
      "PageUp",
      "j",
      "k",
      "p",
      "f",
      "s",
      "1",
      "r",
      "a",
      "o",
      "c",
      "e",
      "l",
    ]) {
      expect(keyAction(key(pressed), help)).toBeUndefined();
    }
    expect(keyAction(key("?"), help)).toEqual({ type: "help" });
    expect(keyAction(key("Escape"), help)).toEqual({ type: "close" });
    expect(keyAction(key("√", { code: "KeyV", altKey: true }), help)).toEqual({ type: "toggle" });
    expect(keyAction(key("√", { code: "KeyV", altKey: true }), { ...help, inOverlay: false })).toEqual({
      type: "toggle",
    });
    expect(keyAction(key("?"), { ...help, inOverlay: false })).toBeUndefined();
    expect(keyAction(key("Escape"), { ...help, inOverlay: false })).toBeUndefined();
  });

  it("Enter opens the selected check in list view without hijacking other controls", () => {
    const enter = key("Enter", { code: "Enter" });
    expect(keyAction(enter, { ...panel, inList: true })).toEqual({ type: "details" });
    expect(keyAction(enter, { ...panel, inList: true, onControl: false })).toEqual({ type: "details" });
    expect(keyAction(enter, { ...panel, inList: true, onControl: true })).toBeUndefined();
    expect(keyAction(enter, { ...panel, inList: false })).toBeUndefined();
    expect(keyAction(enter, { open: true, inOverlay: false, inNote: false, inList: true })).toBeUndefined();
    expect(keyAction(key("Enter", { code: "Enter", metaKey: true }), { ...panel, inList: true })).toBeUndefined();
  });
});
