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
}

export interface ShortcutEnv {
  apple: boolean;
  coarse: boolean;
}

export interface NavigatorLike {
  platform?: string;
  userAgent?: string;
  userAgentData?: { platform?: string };
}

export function isApplePlatform(nav: NavigatorLike | undefined = typeof navigator !== "undefined" ? (navigator as NavigatorLike) : undefined): boolean {
  const platform = nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function resolveEnv(env?: Partial<ShortcutEnv>): ShortcutEnv {
  return {
    apple: env?.apple ?? isApplePlatform(),
    coarse: env?.coarse ?? false,
  };
}

export function formatShortcut(id: "toggle" | "submitNote" | "enter", env?: Partial<ShortcutEnv>): { keys: string[]; text: string } {
  const { apple } = resolveEnv(env);
  if (id === "toggle") return apple ? { keys: ["⌥", "V"], text: "⌥V" } : { keys: ["Alt", "V"], text: "Alt+V" };
  if (id === "submitNote") return apple ? { keys: ["⌘", "↵"], text: "⌘↵" } : { keys: ["Ctrl", "Enter"], text: "Ctrl+Enter" };
  return apple ? { keys: ["↵"], text: "↵" } : { keys: ["Enter"], text: "Enter" };
}

export function shortcutsFor(env?: Partial<ShortcutEnv>): [keys: string[], label: string][] {
  const resolved = resolveEnv(env);
  return [
    [formatShortcut("toggle", resolved).keys, "Open or close Verso"],
    [formatShortcut("enter", resolved).keys, "Open the selected check"],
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
    [formatShortcut("submitNote", resolved).keys, "Fail with the note"],
    [["Esc"], "Leave the note, go back to the list, or close"],
    [["?"], "Show shortcuts"],
  ];
}

export function failNoteError(env?: Partial<ShortcutEnv>): string {
  const resolved = resolveEnv(env);
  if (resolved.coarse) return "Say what is wrong, then tap Fail.";
  return `Say what is wrong, then press ${formatShortcut("submitNote", resolved).text} or Fail.`;
}

export const SHORTCUTS: [keys: string[], label: string][] = shortcutsFor();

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
  if (/^[1-9]$/.test(input.key)) return { type: "jump", index: Number(input.key) - 1 };
  return LETTERS[input.key.toLowerCase()];
}
