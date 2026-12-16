import type { Vote } from "./manifest";

export type KeyAction =
  | { type: "toggle" }
  | { type: "close" }
  | { type: "next" }
  | { type: "prev" }
  | { type: "jump"; index: number }
  | { type: "details" }
  | { type: "vote"; vote: Vote }
  | { type: "setup" }
  | { type: "action" }
  | { type: "open" }
  | { type: "copy" }
  | { type: "save" }
  | { type: "help" }
  | { type: "submitNote" }
  | { type: "leaveNote" };

export interface KeyInput {
  key: string;
  code: string;
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
}

export interface KeyContext {
  open: boolean;
  inOverlay: boolean;
  inNote: boolean;
  inHelp?: boolean;
  inList?: boolean;
  onControl?: boolean;
}

export const SHORTCUTS: [keys: string[], label: string][] = [
  [["⌥", "V"], "Open or close Verso"],
  [["↵"], "Open the selected check"],
  [["1–9"], "Open a check"],
  [["J"], "Next check"],
  [["K"], "Previous check"],
  [["P"], "Pass"],
  [["F"], "Fail (write a note first)"],
  [["S"], "Skip"],
  [["R"], "Create the start state"],
  [["A"], "Run the check's action"],
  [["O"], "Open the start page"],
  [["C"], "Copy results"],
  [["E"], "Save results to a file"],
  [["⌘", "↵"], "Fail with the note"],
  [["Esc"], "Leave the note, go back to the list, or close"],
  [["?"], "Show shortcuts"],
];

const LETTERS: { [key: string]: KeyAction } = {
  j: { type: "next" },
  arrowdown: { type: "next" },
  k: { type: "prev" },
  arrowup: { type: "prev" },
  arrowright: { type: "details" },
  l: { type: "details" },
  p: { type: "vote", vote: "pass" },
  f: { type: "vote", vote: "fail" },
  s: { type: "vote", vote: "skip" },
  r: { type: "setup" },
  a: { type: "action" },
  o: { type: "open" },
  c: { type: "copy" },
  e: { type: "save" },
  "?": { type: "help" },
  escape: { type: "close" },
};

export function keyAction(input: KeyInput, context: KeyContext): KeyAction | undefined {
  const command = input.metaKey || input.ctrlKey;
  if (input.altKey && !command && input.code === "KeyV") return { type: "toggle" };
  if (!context.open) return undefined;
  if (context.inNote) {
    if (input.key === "Escape") return { type: "leaveNote" };
    if (command && input.key === "Enter") return { type: "submitNote" };
    return undefined;
  }
  if (!context.inOverlay || command || input.altKey) return undefined;
  if (context.inHelp) {
    if (input.key === "?") return { type: "help" };
    if (input.key === "Escape") return { type: "close" };
    return undefined;
  }
  if (input.key === "Enter") return context.inList && !context.onControl ? { type: "details" } : undefined;
  if (/^[1-9]$/.test(input.key)) return { type: "jump", index: Number(input.key) - 1 };
  return LETTERS[input.key.toLowerCase()];
}
