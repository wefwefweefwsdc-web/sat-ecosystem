/**
 * A small, closed expression language for curves and inequalities: numbers, `x` and `y`,
 * `+ - * / ^`, parentheses, `|x|`, implicit multiplication (`2x`, `3(x+1)`, `(x-1)(x+2)`), the
 * constants `pi` and `e`, and `sqrt cbrt abs sin cos tan ln log exp`. Parsed by recursive
 * descent into closures — nothing is ever handed to `eval` or `Function`.
 *
 * Input is forgiving about how people write maths: `y = x^2 - 4`, `f(x)=…`, `x²`, `−`, `·`,
 * `\frac{1}{2}x`, `\sqrt{x+1}` and `2^{x}` all parse.
 */
import { repairControls } from "./text";

export type Fn2 = (x: number, y: number) => number;

type Tok =
  | { t: "num"; v: number }
  | { t: "var"; name: "x" | "y" }
  | { t: "const"; v: number }
  | { t: "fn"; name: string }
  | { t: "op"; v: "+" | "-" | "*" | "/" | "^" }
  | { t: "(" }
  | { t: ")" }
  | { t: "|" };

const FUNCS: Record<string, (v: number) => number> = {
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  ln: Math.log,
  log: Math.log10,
  exp: Math.exp,
};
/** Longest first, so `sqrt` is not read as `s`… and `exp` before `e`. */
const NAMES = ["sqrt", "cbrt", "abs", "sin", "cos", "tan", "exp", "log", "ln", "pi", "x", "y", "e"];

export class ExprError extends Error {}

/** One `{…}` argument (balanced) or a single character, after optional spaces. */
function braceArg(s: string, i: number): [string, number] {
  while (s[i] === " ") i++;
  if (s[i] !== "{") return [s[i] ?? "", i + 1];
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "{") depth++;
    else if (s[j] === "}" && --depth === 0) return [s.slice(i + 1, j), j + 1];
  }
  return [s.slice(i + 1), s.length];
}

/** `\frac{a}{b}` → `((a)/(b))`, nested ones included. */
function replaceFrac(s: string, depth: number): string {
  if (depth > 10) throw new ExprError("fractions nested too deeply");
  let out = "";
  let i = 0;
  while (i < s.length) {
    const m = /^\\[dt]?frac/.exec(s.slice(i));
    if (!m) {
      out += s[i];
      i++;
      continue;
    }
    const [a, j] = braceArg(s, i + m[0].length);
    const [b, k] = braceArg(s, j);
    out += `((${replaceFrac(a, depth + 1)})/(${replaceFrac(b, depth + 1)}))`;
    i = k;
  }
  return out;
}

/** Rewrite the LaTeX and Unicode people actually type into the plain grammar. */
export function normalizeExpr(raw: string): string {
  let s = repairControls(raw).replace(/\$/g, "").trim();
  // `y = …`, `f(x) = …`, `g(x)=…` — only the right-hand side is the expression.
  s = s.replace(/^\s*(?:y|[a-zA-Z]\s*\(\s*x\s*\))\s*=\s*/, "");
  s = s
    .replace(/\\left|\\right|\\displaystyle/g, "")
    .replace(/\\(?:cdot|times)/g, "*")
    .replace(/\\div/g, "/")
    .replace(/\\pi/g, "pi")
    .replace(/\\(sqrt|sin|cos|tan|ln|log|exp)/g, "$1")
    .replace(/\\[lr]?vert|\\mid|\\\|/g, "|")
    .replace(/\\,|\\;|\\!|\\ /g, "");
  s = replaceFrac(s, 0);
  s = s.replace(/sqrt\s*\[\s*3\s*\]/g, "cbrt");
  s = s.replace(/[{\[]/g, "(").replace(/[}\]]/g, ")");
  s = s
    .replace(/[−–—]/g, "-")
    .replace(/[×·∙⋅]/g, "*")
    .replace(/÷/g, "/")
    .replace(/π/g, "pi")
    .replace(/√/g, "sqrt")
    .replace(/∛/g, "cbrt")
    .replace(/\*\*/g, "^")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3");
  return s.replace(/\s+/g, " ").trim();
}

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === " ") {
      i++;
      continue;
    }
    const num = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(s.slice(i));
    if (num) {
      out.push({ t: "num", v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      const rest = s.slice(i).toLowerCase();
      const name = NAMES.find((n) => rest.startsWith(n));
      if (!name) throw new ExprError(`unknown name "${s.slice(i).match(/^[a-zA-Z]+/)?.[0] ?? ch}" — use x, y, pi, e, sqrt, abs, …`);
      if (name === "x" || name === "y") out.push({ t: "var", name });
      else if (name === "pi") out.push({ t: "const", v: Math.PI });
      else if (name === "e") out.push({ t: "const", v: Math.E });
      else out.push({ t: "fn", name });
      i += name.length;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") out.push({ t: "op", v: ch });
    else if (ch === "(") out.push({ t: "(" });
    else if (ch === ")") out.push({ t: ")" });
    else if (ch === "|") out.push({ t: "|" });
    else throw new ExprError(`unexpected "${ch}"`);
    i++;
  }
  return out;
}

/** Parse an expression in `x` (and optionally `y`) into a function. Throws `ExprError`. */
export function compileExpr(raw: string): Fn2 {
  const src = normalizeExpr(raw);
  if (!src) throw new ExprError("empty expression");
  if (src.length > 300) throw new ExprError("expression too long");
  const toks = tokenize(src);
  let p = 0;
  let absDepth = 0;
  let depth = 0;
  const peek = () => toks[p];
  const enter = () => {
    if (++depth > 60) throw new ExprError("expression nested too deeply");
  };

  const startsFactor = (t: Tok | undefined) =>
    !!t && (t.t === "num" || t.t === "var" || t.t === "const" || t.t === "fn" || t.t === "(" || (t.t === "|" && absDepth === 0));

  function parseAdd(): Fn2 {
    enter();
    let left = parseMul();
    for (;;) {
      const t = peek();
      if (t?.t === "op" && (t.v === "+" || t.v === "-")) {
        p++;
        const right = parseMul();
        const l = left;
        left = t.v === "+" ? (x, y) => l(x, y) + right(x, y) : (x, y) => l(x, y) - right(x, y);
      } else break;
    }
    depth--;
    return left;
  }

  function parseMul(): Fn2 {
    let left = parseUnary();
    for (;;) {
      const t = peek();
      if (t?.t === "op" && (t.v === "*" || t.v === "/")) {
        p++;
        const right = parseUnary();
        const l = left;
        left = t.v === "*" ? (x, y) => l(x, y) * right(x, y) : (x, y) => l(x, y) / right(x, y);
      } else if (startsFactor(t)) {
        const right = parsePow();
        const l = left;
        left = (x, y) => l(x, y) * right(x, y);
      } else break;
    }
    return left;
  }

  function parseUnary(): Fn2 {
    const t = peek();
    if (t?.t === "op" && (t.v === "-" || t.v === "+")) {
      p++;
      enter();
      const inner = parseUnary();
      depth--;
      return t.v === "-" ? (x, y) => -inner(x, y) : inner;
    }
    return parsePow();
  }

  function parsePow(): Fn2 {
    const base = parsePrimary();
    const t = peek();
    if (t?.t === "op" && t.v === "^") {
      p++;
      enter();
      const exp = parseUnary();
      depth--;
      return (x, y) => Math.pow(base(x, y), exp(x, y));
    }
    return base;
  }

  function parsePrimary(): Fn2 {
    const t = toks[p++];
    if (!t) throw new ExprError("expression ends too early");
    switch (t.t) {
      case "num": {
        const v = t.v;
        return () => v;
      }
      case "const": {
        const v = t.v;
        return () => v;
      }
      case "var":
        return t.name === "x" ? (x) => x : (_x, y) => y;
      case "fn": {
        const f = FUNCS[t.name]!;
        // `sqrt(x)`, or `sqrt x` / `√x`, which take the next power-level term.
        const inner = peek()?.t === "(" ? parsePrimary() : parsePow();
        return (x, y) => f(inner(x, y));
      }
      case "(": {
        enter();
        const inner = parseAdd();
        depth--;
        if (toks[p]?.t !== ")") throw new ExprError("missing )");
        p++;
        return inner;
      }
      case "|": {
        absDepth++;
        enter();
        const inner = parseAdd();
        depth--;
        absDepth--;
        if (toks[p]?.t !== "|") throw new ExprError("missing closing |");
        p++;
        return (x, y) => Math.abs(inner(x, y));
      }
      default:
        throw new ExprError(`unexpected "${t.t === "op" ? t.v : t.t}"`);
    }
  }

  const f = parseAdd();
  if (p < toks.length) {
    const t = toks[p]!;
    throw new ExprError(`unexpected "${t.t === "op" ? t.v : t.t === "num" ? t.v : t.t}"`);
  }
  return f;
}

export type Relation = "<" | "<=" | ">" | ">=" | "=";

/**
 * `a·x + b·y + c (rel) 0` when both sides are linear in x and y, found by sampling; null when
 * they are not (a curve), so the caller falls back to `y (rel) f(x)`.
 */
export function linearForm(lhs: Fn2, rhs: Fn2): { a: number; b: number; c: number } | null {
  const f: Fn2 = (x, y) => lhs(x, y) - rhs(x, y);
  const c = f(0, 0);
  const a = f(1, 0) - c;
  const b = f(0, 1) - c;
  if (![a, b, c].every(Number.isFinite)) return null;
  const probes: Array<[number, number]> = [
    [2.5, -1.75],
    [-3.25, 4.5],
    [7, 3],
  ];
  for (const [x, y] of probes) {
    const v = f(x, y);
    if (!Number.isFinite(v) || Math.abs(v - (a * x + b * y + c)) > 1e-7 * (1 + Math.abs(v))) return null;
  }
  return { a, b, c };
}

/** Split `lhs op rhs` on its one relation sign. */
export function splitRelation(raw: string): { lhs: string; rel: Relation; rhs: string } {
  const s = repairControls(raw)
    .replace(/\$/g, "")
    .replace(/\\(?:leq?|leqslant)(?![a-zA-Z])/g, "<=")
    .replace(/\\(?:geq?|geqslant)(?![a-zA-Z])/g, ">=")
    .replace(/\\lt(?![a-zA-Z])/g, "<")
    .replace(/\\gt(?![a-zA-Z])/g, ">")
    .replace(/≤|=</g, "<=")
    .replace(/≥|=>/g, ">=");
  const m = /^(.*?)(<=|>=|<|>|=)(.*)$/.exec(s);
  if (!m) throw new ExprError("no <, >, ≤, ≥ or = in it");
  const lhs = m[1]!.trim();
  const rhs = m[3]!.trim();
  if (!lhs || !rhs) throw new ExprError("one side of the relation is empty");
  if (/<|>|=/.test(rhs)) throw new ExprError("only one relation sign is allowed");
  return { lhs, rel: m[2] as Relation, rhs };
}
