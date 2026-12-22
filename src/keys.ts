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
  singleKeyShortcuts?: boolean;
  inHelp?: boolean;
  inList?: boolean;
  onControl?: boolean;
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

export function isApplePlatform(
  nav: NavigatorLike | undefined = typeof navigator !== "undefined" ? (navigator as NavigatorLike) : undefined,
): boolean {
  const platform = nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function resolveEnv(env?: Partial<ShortcutEnv>): ShortcutEnv {
  return {
    apple: env?.apple ?? isApplePlatform(),
    coarse: env?.coarse ?? false,
  };
}

export function formatShortcut(
  id: "toggle" | "submitNote" | "enter",
  env?: Partial<ShortcutEnv>,
): { keys: string[]; text: string } {
  const { apple } = resolveEnv(env);
  if (id === "toggle") return apple ? { keys: ["⌥", "V"], text: "⌥V" } : { keys: ["Alt", "V"], text: "Alt+V" };
  if (id === "submitNote")
    return apple ? { keys: ["⌘", "↵"], text: "⌘↵" } : { keys: ["Ctrl", "Enter"], text: "Ctrl+Enter" };
  return apple ? { keys: ["↵"], text: "↵" } : { keys: ["Enter"], text: "Enter" };
}

export function shortcutsFor(env?: Partial<ShortcutEnv>): [keys: string[], label: string, singleKey?: boolean][] {
  const resolved = resolveEnv(env);
  return [
    [formatShortcut("toggle", resolved).keys, "Open or close Verso"],
    [formatShortcut("enter", resolved).keys, "Open the selected check"],
    [["1–9"], "Open a check", true],
    [["J"], "Next check", true],
    [["K"], "Previous check", true],
    [["P"], "Pass", true],
    [["F"], "Fail (write a note first)", true],
    [["S"], "Skip", true],
    [["R"], "Create the start state", true],
    [["A"], "Run the check's action", true],
    [["O"], "Open the start page", true],
    [["C"], "Copy results", true],
    [["E"], "Save results to a file", true],
    [formatShortcut("submitNote", resolved).keys, "Fail with the note"],
    [["Esc"], "Leave the note, go back to the list, or close"],
    [["?"], "Show shortcuts", true],
  ];
}

export function failNoteError(env?: Partial<ShortcutEnv>): string {
  const resolved = resolveEnv(env);
  if (resolved.coarse) return "Say what is wrong, then tap Fail.";
  return `Say what is wrong, then press ${formatShortcut("submitNote", resolved).text} or Fail.`;
}

export function skipNoteError(env?: Partial<ShortcutEnv>): string {
  const resolved = resolveEnv(env);
  if (resolved.coarse) return "Skipping this check blocks the release. Add a note, then tap Skip.";
  return `Skipping this check blocks the release. Add a note, then press ${formatShortcut("submitNote", resolved).text} or Skip.`;
}

export const SHORTCUTS: [keys: string[], label: string, singleKey?: boolean][] = shortcutsFor();

const SPECIAL_KEYS: { [key: string]: KeyAction } = {
  arrowdown: { type: "next" },
  arrowup: { type: "prev" },
  arrowright: { type: "details" },
  escape: { type: "close" },
};

const LETTERS: { [key: string]: KeyAction } = {
  j: { type: "next" },
  k: { type: "prev" },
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
    if (input.key === "?" && context.singleKeyShortcuts !== false) return { type: "help" };
    if (input.key === "Escape") return { type: "close" };
    return undefined;
  }
  if (input.key === "Enter") return context.inList && !context.onControl ? { type: "details" } : undefined;
  const lowered = input.key.toLowerCase();
  if (SPECIAL_KEYS[lowered]) return SPECIAL_KEYS[lowered];
  if (context.singleKeyShortcuts === false) return undefined;
  if (/^[1-9]$/.test(input.key)) return { type: "jump", index: Number(input.key) - 1 };
  return LETTERS[lowered];
}
