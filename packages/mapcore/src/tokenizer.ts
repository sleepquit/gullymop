export type TokenType = "{" | "}" | "(" | ")" | "[" | "]" | "string" | "word";

export interface Token {
  type: TokenType;
  /** For strings, the unescaped content without quotes. */
  value: string;
  /** Offsets into the source, `end` exclusive. */
  start: number;
  end: number;
  line: number;
}

export interface Comment {
  text: string;
  line: number;
}

export class MapSyntaxError extends Error {
  readonly line: number;
  constructor(message: string, line: number) {
    super(`line ${line}: ${message}`);
    this.name = "MapSyntaxError";
    this.line = line;
  }
}

const PUNCT = "{}()[]";

function isWhitespace(c: string): boolean {
  return c === " " || c === "\t" || c === "\r" || c === "\n" || c === "\f" || c === "\v";
}

/**
 * Splits .map source into tokens. Comments (`// ...`) are collected separately.
 *
 * Quoted strings only treat `\"` as an escape. Any other backslash is kept
 * literally, so values such as `Hello\nWorld` (a backslash followed by `n`,
 * which game engines interpret themselves) survive a round-trip unchanged.
 */
export function tokenize(src: string): { tokens: Token[]; comments: Comment[] } {
  const tokens: Token[] = [];
  const comments: Comment[] = [];
  const n = src.length;
  let i = 0;
  let line = 1;

  while (i < n) {
    const c = src[i]!;

    if (c === "\n") {
      line++;
      i++;
      continue;
    }
    if (isWhitespace(c)) {
      i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      let j = i + 2;
      while (j < n && src[j] !== "\n") j++;
      comments.push({ text: src.slice(i + 2, j).trim(), line });
      i = j;
      continue;
    }
    if (PUNCT.includes(c)) {
      tokens.push({ type: c as TokenType, value: c, start: i, end: i + 1, line });
      i++;
      continue;
    }
    if (c === '"') {
      const startLine = line;
      let j = i + 1;
      let out = "";
      for (;;) {
        if (j >= n) throw new MapSyntaxError("unterminated string", startLine);
        const d = src[j]!;
        if (d === "\\" && src[j + 1] === '"') {
          out += '"';
          j += 2;
          continue;
        }
        if (d === '"') break;
        if (d === "\n") line++;
        out += d;
        j++;
      }
      tokens.push({ type: "string", value: out, start: i, end: j + 1, line: startLine });
      i = j + 1;
      continue;
    }

    // Bare word: runs until whitespace, punctuation, a quote, or a comment.
    let j = i;
    while (j < n) {
      const d = src[j]!;
      if (isWhitespace(d) || PUNCT.includes(d) || d === '"') break;
      if (d === "/" && src[j + 1] === "/") break;
      j++;
    }
    tokens.push({ type: "word", value: src.slice(i, j), start: i, end: j, line });
    i = j;
  }

  return { tokens, comments };
}
