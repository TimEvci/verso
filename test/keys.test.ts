import { describe, expect, it } from "vitest";
import { failNoteError, formatShortcut, isApplePlatform, type KeyContext, keyAction, shortcutsFor } from "../src/keys";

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

  it("detects Apple platforms vs Windows and Linux", () => {
    expect(isApplePlatform({ platform: "MacIntel" })).toBe(true);
    expect(isApplePlatform({ userAgentData: { platform: "macOS" } })).toBe(true);
    expect(isApplePlatform({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)" })).toBe(true);
    expect(isApplePlatform({ platform: "Win32" })).toBe(false);
    expect(isApplePlatform({ platform: "Linux x86_64" })).toBe(false);
  });

  it("formats shortcuts for macOS and non-macOS platforms", () => {
    expect(formatShortcut("toggle", { apple: true })).toEqual({ keys: ["⌥", "V"], text: "⌥V" });
    expect(formatShortcut("submitNote", { apple: true })).toEqual({ keys: ["⌘", "↵"], text: "⌘↵" });
    expect(formatShortcut("toggle", { apple: false })).toEqual({ keys: ["Alt", "V"], text: "Alt+V" });
    expect(formatShortcut("submitNote", { apple: false })).toEqual({ keys: ["Ctrl", "Enter"], text: "Ctrl+Enter" });

    const macList = shortcutsFor({ apple: true });
    expect(macList[0]?.[0]).toEqual(["⌥", "V"]);
    expect(macList.find(([, label]) => label === "Fail with the note")?.[0]).toEqual(["⌘", "↵"]);

    const winList = shortcutsFor({ apple: false });
    expect(winList[0]?.[0]).toEqual(["Alt", "V"]);
    expect(winList.find(([, label]) => label === "Fail with the note")?.[0]).toEqual(["Ctrl", "Enter"]);
  });

  it("adapts fail-note validation copy to platform and pointer type", () => {
    expect(failNoteError({ apple: true, coarse: false })).toBe("Say what is wrong, then press ⌘↵ or Fail.");
    expect(failNoteError({ apple: false, coarse: false })).toBe("Say what is wrong, then press Ctrl+Enter or Fail.");
    expect(failNoteError({ apple: true, coarse: true })).toBe("Say what is wrong, then tap Fail.");
    expect(failNoteError({ apple: false, coarse: true })).toBe("Say what is wrong, then tap Fail.");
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

  it("in detail, ignores ArrowDown and ArrowUp so native scrolling works, while keeping other shortcuts active", () => {
    const detail: KeyContext = { ...panel, inDetail: true };
    expect(keyAction(key("ArrowDown"), detail)).toBeUndefined();
    expect(keyAction(key("ArrowUp"), detail)).toBeUndefined();
    expect(keyAction(key("ArrowDown"), { ...detail, singleKeyShortcuts: false })).toBeUndefined();
    expect(keyAction(key("ArrowUp"), { ...detail, singleKeyShortcuts: false })).toBeUndefined();
    expect(keyAction(key("ArrowDown"), { ...detail, singleKeyShortcuts: true })).toBeUndefined();
    expect(keyAction(key("ArrowUp"), { ...detail, singleKeyShortcuts: true })).toBeUndefined();

    // Non-vertical shortcuts stay active in detail view.
    expect(keyAction(key("Escape"), detail)).toEqual({ type: "close" });
    expect(keyAction(key("Escape"), { ...detail, singleKeyShortcuts: false })).toEqual({ type: "close" });
    expect(keyAction(key("j"), detail)).toEqual({ type: "next" });
    expect(keyAction(key("k"), detail)).toEqual({ type: "prev" });
    expect(keyAction(key("p"), detail)).toEqual({ type: "vote", vote: "pass" });
    expect(keyAction(key("f"), detail)).toEqual({ type: "vote", vote: "fail" });
    expect(keyAction(key("s"), detail)).toEqual({ type: "vote", vote: "skip" });
    expect(keyAction(key("r"), detail)).toEqual({ type: "setup" });
    expect(keyAction(key("a"), detail)).toEqual({ type: "action" });
    expect(keyAction(key("o"), detail)).toEqual({ type: "open" });
    expect(keyAction(key("c"), detail)).toEqual({ type: "copy" });
    expect(keyAction(key("e"), detail)).toEqual({ type: "save" });
    expect(keyAction(key("2"), detail)).toEqual({ type: "jump", index: 1 });
    expect(keyAction(key("?"), detail)).toEqual({ type: "help" });

    // Precedence with inNote and inHelp remains unchanged.
    expect(keyAction(key("Escape"), { ...detail, inNote: true })).toEqual({ type: "leaveNote" });
    expect(keyAction(key("p"), { ...detail, inNote: true })).toBeUndefined();
    expect(keyAction(key("j"), { ...detail, inHelp: true })).toBeUndefined();
    expect(keyAction(key("Escape"), { ...detail, inHelp: true })).toEqual({ type: "close" });

    // List-view vertical arrow navigation stays intact when not in detail view.
    expect(keyAction(key("ArrowDown"), { ...panel, inDetail: false, inList: true })).toEqual({ type: "next" });
    expect(keyAction(key("ArrowUp"), { ...panel, inDetail: false, inList: true })).toEqual({ type: "prev" });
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
