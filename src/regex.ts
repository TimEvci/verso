export const MAX_EVIDENCE_MATCH_LENGTH = 512;
const MAX_GROUP_DEPTH = 16;
const MAX_QUANTIFIER_REPEAT = 100;

interface CharSet {
  ascii: bigint;
  nonAscii: boolean;
}

const ALL_ASCII = (1n << 128n) - 1n;
const EMPTY_SET: CharSet = { ascii: 0n, nonAscii: false };
const ANY_SET: CharSet = { ascii: ALL_ASCII, nonAscii: true };
const DOT_SET: CharSet = { ascii: ALL_ASCII & ~(1n << 10n) & ~(1n << 13n), nonAscii: true };

function rangeBits(from: number, to: number): bigint {
  let bits = 0n;
  const start = Math.max(0, from);
  const end = Math.min(127, to);
  for (let code = start; code <= end; code++) {
    bits |= 1n << BigInt(code);
  }
  return bits;
}

const DIGIT_BITS = rangeBits(48, 57); // 0-9
const WORD_BITS = rangeBits(48, 57) | rangeBits(65, 90) | rangeBits(97, 122) | (1n << 95n); // 0-9A-Za-z_
const SPACE_BITS = (1n << 9n) | (1n << 10n) | (1n << 11n) | (1n << 12n) | (1n << 13n) | (1n << 32n);

const DIGIT_SET: CharSet = { ascii: DIGIT_BITS, nonAscii: false };
const NOT_DIGIT_SET: CharSet = { ascii: ALL_ASCII & ~DIGIT_BITS, nonAscii: true };
const WORD_SET: CharSet = { ascii: WORD_BITS, nonAscii: false };
const NOT_WORD_SET: CharSet = { ascii: ALL_ASCII & ~WORD_BITS, nonAscii: true };
const SPACE_SET: CharSet = { ascii: SPACE_BITS, nonAscii: false };
const NOT_SPACE_SET: CharSet = { ascii: ALL_ASCII & ~SPACE_BITS, nonAscii: true };

function charSetFromCode(code: number): CharSet {
  return code >= 0 && code < 128 ? { ascii: 1n << BigInt(code), nonAscii: false } : { ascii: 0n, nonAscii: true };
}

function union(a: CharSet, b: CharSet): CharSet {
  return { ascii: a.ascii | b.ascii, nonAscii: a.nonAscii || b.nonAscii };
}

function negate(cs: CharSet): CharSet {
  return { ascii: ALL_ASCII & ~cs.ascii, nonAscii: true };
}

function intersects(a: CharSet, b: CharSet): boolean {
  return (a.ascii & b.ascii) !== 0n || (a.nonAscii && b.nonAscii);
}

type Node =
  | { kind: "empty" }
  | { kind: "anchor" }
  | { kind: "char"; set: CharSet }
  | { kind: "group"; body: Node; lookaround: boolean }
  | { kind: "sequence"; items: Node[] }
  | { kind: "alternation"; branches: Node[] }
  | { kind: "quantifier"; body: Node; min: number; max: number };

class RegexSafetyError extends Error {}

class Parser {
  private pos = 0;
  private depth = 0;

  constructor(private readonly pattern: string) {}

  parse(): Node {
    const node = this.parseAlternation();
    if (this.pos !== this.pattern.length) {
      throw new RegexSafetyError("unexpected token in regular expression");
    }
    return node;
  }

  private peek(): string | undefined {
    return this.pattern[this.pos];
  }

  private parseAlternation(): Node {
    const branches: Node[] = [this.parseSequence()];
    while (this.peek() === "|") {
      this.pos++;
      branches.push(this.parseSequence());
    }
    return branches.length === 1 ? branches[0]! : { kind: "alternation", branches };
  }

  private parseSequence(): Node {
    const items: Node[] = [];
    while (this.pos < this.pattern.length) {
      const ch = this.peek();
      if (ch === "|" || ch === ")") break;
      items.push(this.parseQuantified());
    }
    if (items.length === 0) return { kind: "empty" };
    return items.length === 1 ? items[0]! : { kind: "sequence", items };
  }

  private parseQuantified(): Node {
    let atom = this.parseAtom();
    while (this.pos < this.pattern.length) {
      const quant = this.tryParseQuantifier();
      if (!quant) break;
      if (quant.min > MAX_QUANTIFIER_REPEAT || (Number.isFinite(quant.max) && quant.max > MAX_QUANTIFIER_REPEAT)) {
        throw new RegexSafetyError(`quantifier repetition exceeds limit of ${MAX_QUANTIFIER_REPEAT}`);
      }
      atom = { kind: "quantifier", body: atom, min: quant.min, max: quant.max };
    }
    return atom;
  }

  private tryParseQuantifier(): { min: number; max: number } | undefined {
    const ch = this.peek();
    if (ch === "*") {
      this.pos++;
      if (this.peek() === "?") this.pos++;
      return { min: 0, max: Infinity };
    }
    if (ch === "+") {
      this.pos++;
      if (this.peek() === "?") this.pos++;
      return { min: 1, max: Infinity };
    }
    if (ch === "?") {
      this.pos++;
      if (this.peek() === "?") this.pos++;
      return { min: 0, max: 1 };
    }
    if (ch === "{") {
      const slice = this.pattern.slice(this.pos);
      const match = /^\{(\d+)(?:,(\d*))?\}/.exec(slice);
      if (match) {
        this.pos += match[0].length;
        if (this.peek() === "?") this.pos++;
        const min = Number(match[1]);
        const max = match[2] === undefined ? min : match[2] === "" ? Infinity : Number(match[2]);
        return { min, max };
      }
    }
    return undefined;
  }

  private parseAtom(): Node {
    const ch = this.peek()!;
    if (ch === "(") return this.parseGroup();
    if (ch === "[") return this.parseCharClass();
    if (ch === "\\") return this.parseEscape();
    if (ch === "^" || ch === "$") {
      this.pos++;
      return { kind: "anchor" };
    }
    if (ch === ".") {
      this.pos++;
      return { kind: "char", set: DOT_SET };
    }
    this.pos++;
    return { kind: "char", set: charSetFromCode(ch.charCodeAt(0)) };
  }

  private parseGroup(): Node {
    this.pos++; // '('
    this.depth++;
    if (this.depth > MAX_GROUP_DEPTH) {
      throw new RegexSafetyError(`group nesting exceeds limit of ${MAX_GROUP_DEPTH}`);
    }
    let lookaround = false;
    if (this.peek() === "?") {
      this.pos++;
      const next = this.peek();
      if (next === ":") {
        this.pos++;
      } else if (next === "=" || next === "!") {
        this.pos++;
        lookaround = true;
      } else if (next === "<") {
        this.pos++;
        const after = this.peek();
        if (after === "=" || after === "!") {
          this.pos++;
          lookaround = true;
        } else {
          // Named capture group (?<name>...)
          const end = this.pattern.indexOf(">", this.pos);
          if (end >= 0) this.pos = end + 1;
        }
      } else {
        throw new RegexSafetyError("inline modifiers are not allowed in evidence patterns");
      }
    }
    const body = this.parseAlternation();
    if (this.peek() === ")") this.pos++;
    this.depth--;
    return { kind: "group", body, lookaround };
  }

  private parseCharClass(): Node {
    this.pos++; // '['
    let negated = false;
    if (this.peek() === "^") {
      negated = true;
      this.pos++;
    }
    let set: CharSet = EMPTY_SET;
    let prevCode: number | undefined;
    while (this.pos < this.pattern.length && this.peek() !== "]") {
      if (
        this.peek() === "-" &&
        prevCode !== undefined &&
        this.pos + 1 < this.pattern.length &&
        this.pattern[this.pos + 1] !== "]"
      ) {
        this.pos++; // '-'
        const end = this.parseClassElement();
        if (end.code !== undefined) {
          const from = Math.min(prevCode, end.code);
          const to = Math.max(prevCode, end.code);
          set = union(set, {
            ascii: rangeBits(from, to),
            nonAscii: to >= 128,
          });
        } else {
          set = union(set, end.set);
        }
        prevCode = undefined;
        continue;
      }
      const elem = this.parseClassElement();
      set = union(set, elem.set);
      prevCode = elem.code;
    }
    if (this.peek() === "]") this.pos++;
    return { kind: "char", set: negated ? negate(set) : set };
  }

  private parseClassElement(): { set: CharSet; code?: number } {
    const ch = this.peek()!;
    if (ch === "\\") {
      this.pos++;
      return this.parseEscapeChar(true);
    }
    this.pos++;
    const code = ch.charCodeAt(0);
    return { set: charSetFromCode(code), code };
  }

  private parseEscape(): Node {
    this.pos++; // '\'
    const ch = this.peek();
    if (!ch) return { kind: "empty" };
    if (ch === "b" || ch === "B") {
      this.pos++;
      return { kind: "anchor" };
    }
    if (ch >= "1" && ch <= "9") {
      throw new RegexSafetyError("backreferences are not allowed in evidence patterns");
    }
    if (ch === "k" && this.pattern[this.pos + 1] === "<") {
      throw new RegexSafetyError("backreferences are not allowed in evidence patterns");
    }
    const escaped = this.parseEscapeChar(false);
    return { kind: "char", set: escaped.set };
  }

  private parseEscapeChar(inClass: boolean): { set: CharSet; code?: number } {
    const ch = this.peek()!;
    this.pos++;
    switch (ch) {
      case "d":
        return { set: DIGIT_SET };
      case "D":
        return { set: NOT_DIGIT_SET };
      case "w":
        return { set: WORD_SET };
      case "W":
        return { set: NOT_WORD_SET };
      case "s":
        return { set: SPACE_SET };
      case "S":
        return { set: NOT_SPACE_SET };
      case "p":
      case "P": {
        if (this.peek() === "{") {
          const end = this.pattern.indexOf("}", this.pos);
          if (end >= 0) this.pos = end + 1;
        }
        return { set: ANY_SET };
      }
      case "t":
        return { set: charSetFromCode(9), code: 9 };
      case "n":
        return { set: charSetFromCode(10), code: 10 };
      case "v":
        return { set: charSetFromCode(11), code: 11 };
      case "f":
        return { set: charSetFromCode(12), code: 12 };
      case "r":
        return { set: charSetFromCode(13), code: 13 };
      case "0":
        return { set: charSetFromCode(0), code: 0 };
      case "x": {
        const hex = this.pattern.slice(this.pos, this.pos + 2);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          this.pos += 2;
          const code = Number.parseInt(hex, 16);
          return { set: charSetFromCode(code), code };
        }
        return { set: charSetFromCode(ch.charCodeAt(0)), code: ch.charCodeAt(0) };
      }
      case "u": {
        if (this.peek() === "{") {
          const end = this.pattern.indexOf("}", this.pos);
          if (end >= 0) {
            const hex = this.pattern.slice(this.pos + 1, end);
            this.pos = end + 1;
            const code = Number.parseInt(hex, 16);
            return { set: charSetFromCode(code), code };
          }
        }
        const hex = this.pattern.slice(this.pos, this.pos + 4);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          this.pos += 4;
          const code = Number.parseInt(hex, 16);
          return { set: charSetFromCode(code), code };
        }
        return { set: charSetFromCode(ch.charCodeAt(0)), code: ch.charCodeAt(0) };
      }
      case "c": {
        if (this.pos < this.pattern.length) {
          const code = this.pattern.charCodeAt(this.pos++) % 32;
          return { set: charSetFromCode(code), code };
        }
        return { set: charSetFromCode(ch.charCodeAt(0)), code: ch.charCodeAt(0) };
      }
      default: {
        if (inClass && ch === "b") return { set: charSetFromCode(8), code: 8 };
        const code = ch.charCodeAt(0);
        return { set: charSetFromCode(code), code };
      }
    }
  }
}

interface NodeInfo {
  nullable: boolean;
  first: CharSet;
  leadingUnbounded: CharSet;
  trailingUnbounded: CharSet;
  hasQuantifier: boolean;
  hasVariableQuantifier: boolean;
}

function analyze(node: Node, insideRepetition: boolean): NodeInfo {
  switch (node.kind) {
    case "empty":
    case "anchor":
      return {
        nullable: true,
        first: EMPTY_SET,
        leadingUnbounded: EMPTY_SET,
        trailingUnbounded: EMPTY_SET,
        hasQuantifier: false,
        hasVariableQuantifier: false,
      };
    case "char":
      return {
        nullable: false,
        first: node.set,
        leadingUnbounded: EMPTY_SET,
        trailingUnbounded: EMPTY_SET,
        hasQuantifier: false,
        hasVariableQuantifier: false,
      };
    case "group": {
      const inner = analyze(node.body, insideRepetition);
      if (node.lookaround) {
        return {
          nullable: true,
          first: EMPTY_SET,
          leadingUnbounded: EMPTY_SET,
          trailingUnbounded: EMPTY_SET,
          hasQuantifier: inner.hasQuantifier,
          hasVariableQuantifier: inner.hasVariableQuantifier,
        };
      }
      return inner;
    }
    case "sequence": {
      let nullable = true;
      let first = EMPTY_SET;
      let leadingUnbounded = EMPTY_SET;
      let trailingUnbounded = EMPTY_SET;
      let hasQuantifier = false;
      let hasVariableQuantifier = false;

      for (const item of node.items) {
        const info = analyze(item, insideRepetition);
        if (intersects(trailingUnbounded, info.leadingUnbounded)) {
          throw new RegexSafetyError("adjacent overlapping unbounded quantifiers are not allowed");
        }
        if (nullable) {
          first = union(first, info.first);
          leadingUnbounded = union(leadingUnbounded, info.leadingUnbounded);
        }
        nullable = nullable && info.nullable;
        trailingUnbounded = info.nullable ? union(trailingUnbounded, info.trailingUnbounded) : info.trailingUnbounded;
        hasQuantifier = hasQuantifier || info.hasQuantifier;
        hasVariableQuantifier = hasVariableQuantifier || info.hasVariableQuantifier;
      }
      return { nullable, first, leadingUnbounded, trailingUnbounded, hasQuantifier, hasVariableQuantifier };
    }
    case "alternation": {
      const infos = node.branches.map((branch) => analyze(branch, insideRepetition));
      if (insideRepetition) {
        for (let i = 0; i < infos.length; i++) {
          if (infos[i]!.nullable) {
            throw new RegexSafetyError("empty alternation branch inside a repetition is not allowed");
          }
          for (let j = i + 1; j < infos.length; j++) {
            if (intersects(infos[i]!.first, infos[j]!.first)) {
              throw new RegexSafetyError("overlapping alternation inside a repetition is not allowed");
            }
          }
        }
      }
      let nullable = false;
      let first = EMPTY_SET;
      let leadingUnbounded = EMPTY_SET;
      let trailingUnbounded = EMPTY_SET;
      let hasQuantifier = false;
      let hasVariableQuantifier = false;
      for (const info of infos) {
        nullable = nullable || info.nullable;
        first = union(first, info.first);
        leadingUnbounded = union(leadingUnbounded, info.leadingUnbounded);
        trailingUnbounded = union(trailingUnbounded, info.trailingUnbounded);
        hasQuantifier = hasQuantifier || info.hasQuantifier;
        hasVariableQuantifier = hasVariableQuantifier || info.hasVariableQuantifier;
      }
      return { nullable, first, leadingUnbounded, trailingUnbounded, hasQuantifier, hasVariableQuantifier };
    }
    case "quantifier": {
      const repeating = node.max > 1;
      const variable = node.min !== node.max;
      if (insideRepetition && (repeating || variable)) {
        throw new RegexSafetyError("nested quantifiers are not allowed");
      }
      const inner = analyze(node.body, insideRepetition || repeating);
      if (repeating && inner.nullable) {
        throw new RegexSafetyError("repetition of an expression that can match empty text is not allowed");
      }
      if (repeating && (inner.hasQuantifier || inner.hasVariableQuantifier)) {
        throw new RegexSafetyError("nested quantifiers are not allowed");
      }
      const unbounded = node.max === Infinity;
      const leadingUnbounded = unbounded ? inner.first : node.max === 0 ? EMPTY_SET : inner.leadingUnbounded;
      const trailingUnbounded = unbounded ? inner.first : node.max === 0 ? EMPTY_SET : inner.trailingUnbounded;
      return {
        nullable: node.min === 0 || inner.nullable,
        first: node.max === 0 ? EMPTY_SET : inner.first,
        leadingUnbounded,
        trailingUnbounded,
        hasQuantifier: true,
        hasVariableQuantifier: variable || inner.hasVariableQuantifier,
      };
    }
  }
}

export function checkEvidenceRegexSafety(pattern: string): { ok: true } | { ok: false; reason: string } {
  try {
    const ast = new Parser(pattern).parse();
    analyze(ast, false);
  } catch (error) {
    const detail = error instanceof RegexSafetyError ? error.message : "unsafe regular expression";
    return { ok: false, reason: `"match" is an unsafe regular expression (${detail})` };
  }
  return { ok: true };
}

export function validateEvidenceRegex(pattern: string): { ok: true } | { ok: false; reason: string } {
  if (pattern.length > MAX_EVIDENCE_MATCH_LENGTH) {
    return {
      ok: false,
      reason: `"match" exceeds maximum length of ${MAX_EVIDENCE_MATCH_LENGTH} characters`,
    };
  }
  try {
    new RegExp(pattern);
  } catch {
    return { ok: false, reason: '"match" is not a valid regular expression' };
  }
  return checkEvidenceRegexSafety(pattern);
}
