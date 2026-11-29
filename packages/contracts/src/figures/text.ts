/**
 * Labels: what a model or an admin types → runs of SVG text, and how wide they will be.
 *
 * A label may carry a little LaTeX (`$x^2$`, `\theta`, `45^\circ`), which becomes Unicode, and
 * a little markup: `*x*` is italic, `^2` / `^{10}` is a superscript, `_1` / `_{ab}` a subscript.
 * Without explicit `*`, a short math-looking label italicises its variables the way exam
 * figures do (`x°`, `y = 2x + 3`, `AB`), and a label that reads as words is left upright.
 *
 * The SVG is shown through an `<img>`, so it can only use fonts the device already has. Widths
 * are estimated from Helvetica's metrics (Arial shares them), which is close enough to keep a
 * legend from overlapping itself.
 */
import { attrs, el, num, xml, type AttrValue } from "./svg";

export const FONT = "Arial, Helvetica, sans-serif";

export interface Run {
  text: string;
  italic: boolean;
  shift: 0 | 1 | -1; // 1 superscript, -1 subscript
}

/** Undo what a JSON string did to single-backslash LaTeX: `"\theta"` is a tab then `heta`. */
export function repairControls(s: string): string {
  return s
    .replace(/\f(?=[a-zA-Z])/g, "\\f")
    .replace(/\x08(?=[a-zA-Z])/g, "\\b")
    .replace(/\r(?=ight|ho|angle)/g, "\\r")
    .replace(/\t(?=imes|heta|ext|frac|riangle|au|an)/g, "\\t")
    .replace(/\n(?=eq|e(?![a-z])|abla|u(?![a-z]))/g, "\\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", Delta: "Δ", epsilon: "ε", theta: "θ", Theta: "Θ",
  lambda: "λ", mu: "μ", pi: "π", Pi: "Π", rho: "ρ", sigma: "σ", Sigma: "Σ", tau: "τ", phi: "φ",
  Phi: "Φ", omega: "ω", Omega: "Ω",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", sim: "~", cong: "≅",
  times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓", infty: "∞", degree: "°", circ: "°",
  angle: "∠", measuredangle: "∠", triangle: "△", parallel: "∥", perp: "⊥", ell: "ℓ",
  rightarrow: "→", to: "→", leftarrow: "←", percent: "%",
  lt: "<", gt: ">", ldots: "…", dots: "…", cdots: "⋯", prime: "′",
};

/** Read a `{...}` group starting at `i` (which must be `{`); returns its body and the index after it. */
function group(s: string, i: number): [string, number] {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "{") depth++;
    else if (s[j] === "}") {
      depth--;
      if (depth === 0) return [s.slice(i + 1, j), j + 1];
    }
  }
  return [s.slice(i + 1), s.length];
}

/** One argument: a `{group}` or a single character. */
function arg(s: string, i: number): [string, number] {
  while (s[i] === " ") i++;
  if (s[i] === "{") return group(s, i);
  return [s[i] ?? "", i + 1];
}

/**
 * LaTeX → Unicode plus this module's markup. `$` delimiters vanish; `\frac{a}{b}` is `a/b`;
 * `\sqrt{x}` is `√x`; `^{\circ}` is `°`; unknown commands lose their backslash.
 */
export function latexToPlain(input: string, depth = 0): string {
  if (depth > 8) return input;
  let s = repairControls(input).replace(/\\\$/g, "").replace(/\$/g, "").replace(//g, "$");
  s = s.replace(/\^\s*\{\s*\\circ\s*\}|\^\s*\\circ(?![a-zA-Z])|\\circ(?![a-zA-Z])|\\degree(?![a-zA-Z])/g, "°");
  let out = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch !== "\\") {
      out += ch;
      i++;
      continue;
    }
    const m = /^[a-zA-Z]+/.exec(s.slice(i + 1));
    if (!m) {
      // `\,` `\;` `\ ` are spaces; `\%` `\{` `\}` `\_` `\&` `\#` are the character itself.
      const next = s[i + 1] ?? "";
      out += /[,;: !]/.test(next) ? " " : next;
      i += 2;
      continue;
    }
    const name = m[0];
    i += 1 + name.length;
    if (name === "frac" || name === "dfrac" || name === "tfrac") {
      const [a, j] = arg(s, i);
      const [b, k] = arg(s, j);
      const wrapPart = (t: string) => {
        const plain = latexToPlain(t, depth + 1);
        return /^[\w.°]+$/.test(plain) ? plain : `(${plain})`;
      };
      out += `${wrapPart(a)}/${wrapPart(b)}`;
      i = k;
    } else if (name === "sqrt") {
      let k = i;
      while (s[k] === " ") k++;
      let root = "√";
      if (s[k] === "[") {
        const close = s.indexOf("]", k);
        const idx = close === -1 ? "" : s.slice(k + 1, close).trim();
        root = idx === "3" ? "∛" : idx === "4" ? "∜" : "√";
        k = close === -1 ? k + 1 : close + 1;
      }
      const [a, j] = arg(s, k);
      const body = latexToPlain(a, depth + 1);
      out += root + (body.length > 1 && !/^\w+$/.test(body) ? `(${body})` : body);
      i = j;
    } else if (
      /^(text|mathrm|textrm|mathit|mathbf|textbf|textit|operatorname|overline|underline|vec|hat|bar|mathsf|boldsymbol)$/.test(name)
    ) {
      const [a, j] = arg(s, i);
      out += latexToPlain(a, depth + 1);
      i = j;
    } else if (/^(left|right|big|Big|bigg|Bigg|displaystyle|textstyle)$/.test(name)) {
      // the delimiter that follows is kept as itself
    } else if (/^(sin|cos|tan|log|ln|exp|min|max)$/.test(name)) {
      out += name;
    } else {
      out += SYMBOLS[name] ?? name;
    }
  }
  return out;
}

const WORD = /[A-Za-z]+/g;
const FUNCTION_NAMES = new Set(["sin", "cos", "tan", "log", "ln", "exp", "min", "max"]);
const UNITS = new Set(["cm", "mm", "km", "kg", "mg", "ml", "mL", "ft", "in", "yd", "mi", "lb", "oz", "hr", "h", "s", "m", "g", "L"]);

/**
 * Is this a short math label whose letters are variables? Only when no run of letters is a
 * word: `Time (hours)` reads upright, `y = 2x + 3`, `x°` and `AB` read italic.
 */
function mathLike(s: string): boolean {
  if (s.length > 40) return false;
  for (const m of s.matchAll(WORD)) {
    const w = m[0];
    if (FUNCTION_NAMES.has(w)) continue;
    if (w.length >= 3) return false;
    if (w.length === 2 && w !== w.toUpperCase() && w !== w.toLowerCase()) return false;
  }
  return true;
}

/**
 * Split a label into runs. `auto: false` keeps letters upright unless `*marked*` — for
 * category names and legends, where `A` is a group, not a variable.
 */
export function parseRuns(label: string, auto = true): Run[] {
  // A hyphen between letters stays a hyphen (`M-type`, `x-axis`); any other is a minus. (No
  // lookbehind: older Safari cannot parse one, and the chunk would fail to load.)
  const s = latexToPlain(label).replace(/-/g, (_m: string, at: number, all: string) =>
    /[A-Za-z]/.test(all[at - 1] ?? "") && /[A-Za-z]/.test(all[at + 1] ?? "") ? "-" : "−",
  );
  const explicitItalic = /\*[^*]+\*/.test(s);
  const autoItalic = auto && !explicitItalic && mathLike(s);
  const runs: Run[] = [];
  const push = (t: string, italic: boolean, shift: Run["shift"]) => {
    if (!t) return;
    const last = runs[runs.length - 1];
    if (last && last.italic === italic && last.shift === shift) last.text += t;
    else runs.push({ text: t, italic, shift });
  };
  const emitAuto = (t: string, shift: Run["shift"]) => {
    let last = 0;
    for (const m of t.matchAll(WORD)) {
      const w = m[0];
      const at = m.index ?? 0;
      push(t.slice(last, at), false, shift);
      const afterNumber = /\d\s*$/.test(t.slice(0, at));
      const upright = FUNCTION_NAMES.has(w) || (UNITS.has(w) && (afterNumber || w.length === 2));
      push(w, !upright, shift);
      last = at + w.length;
    }
    push(t.slice(last), false, shift);
  };
  const pieces: Array<{ text: string; italic: boolean }> = [];
  if (explicitItalic) {
    let italic = false;
    for (const part of s.split("*")) {
      pieces.push({ text: part, italic });
      italic = !italic;
    }
  } else {
    pieces.push({ text: s, italic: false });
  }
  for (const piece of pieces) {
    const t = piece.text;
    let i = 0;
    let plain = "";
    const flush = () => {
      if (!plain) return;
      if (autoItalic) emitAuto(plain, 0);
      else push(plain, piece.italic, 0);
      plain = "";
    };
    while (i < t.length) {
      const ch = t[i]!;
      if ((ch === "^" || ch === "_") && i + 1 < t.length && t[i + 1] !== " ") {
        flush();
        let body: string;
        if (t[i + 1] === "{") {
          const [b, j] = group(t, i + 1);
          body = b;
          i = j;
        } else {
          // `^-1` and `^10` take the whole signed number; anything else, one character.
          const m = /^[-−]?\d+(?:\.\d+)?|^./u.exec(t.slice(i + 1));
          body = m ? m[0] : "";
          i += 1 + body.length;
        }
        const shift: Run["shift"] = ch === "^" ? 1 : -1;
        if (autoItalic) emitAuto(body, shift);
        else push(body, piece.italic, shift);
        continue;
      }
      plain += ch;
      i++;
    }
    flush();
  }
  return runs;
}

/** Helvetica advance widths in 1/1000 em for printable ASCII, from the AFM (Arial shares them). */
const WIDTHS: Record<string, number> = (() => {
  const table: Record<string, number> = {};
  const rows: Array<[string, number]> = [
    ["'", 191],
    ["ijl", 222],
    ["|", 260],
    [" !,./:;I[\\]ft", 278],
    ["()-`r", 333],
    ["{}", 334],
    ['"', 355],
    ["*", 389],
    ["^", 469],
    ["Jckstvxyz", 500],
    ["#$0123456789?L_abdeghnopqu", 556],
    ["+<=>~", 584],
    ["FTZ", 611],
    ["&ABEKPSVXY", 667],
    ["CDHNRUw", 722],
    ["GOQ", 778],
    ["Mm", 833],
    ["%", 889],
    ["W", 944],
    ["@", 1015],
  ];
  for (const [chars, w] of rows) for (const c of chars) table[c] = w;
  table["t"] = 278;
  table["s"] = 500;
  return table;
})();

function charWidth(c: string): number {
  const w = WIDTHS[c];
  if (w !== undefined) return w;
  if (/[̀-ͯ]/.test(c)) return 0;
  if (/[°′]/.test(c)) return 400;
  if (c === "·") return 278;
  if (/[−≤≥≠≈±×÷]/.test(c)) return 584;
  return 600;
}

/** Estimated width in px of runs at `size`; `bold` widens by the usual ~6%. */
export function runsWidth(runs: readonly Run[], size: number, bold = false): number {
  let w = 0;
  for (const r of runs) {
    const s = r.shift === 0 ? size : size * 0.7;
    for (const c of r.text) w += (charWidth(c) / 1000) * s;
  }
  return bold ? w * 1.06 : w;
}

export function textWidth(label: string, size: number, bold = false, auto = true): number {
  return runsWidth(parseRuns(label, auto), size, bold);
}

export type Anchor = "start" | "middle" | "end";
export type VAlign = "baseline" | "middle" | "top" | "bottom";

export interface TextOptions {
  size?: number;
  anchor?: Anchor;
  valign?: VAlign;
  bold?: boolean;
  fill?: string;
  /** A white outline behind the glyphs, so a label stays legible over grid lines. */
  halo?: boolean;
  rotate?: number;
  italic?: boolean;
  /** Italicise math variables automatically (default true). */
  auto?: boolean;
}

/** The baseline for a box whose `valign` edge is at `y`. */
function baselineFor(y: number, size: number, valign: VAlign): number {
  switch (valign) {
    case "middle":
      return y + size * 0.35;
    case "top":
      return y + size * 0.78;
    case "bottom":
      return y - size * 0.24;
    default:
      return y;
  }
}

/** A `<text>` element for one line of label markup. */
export function text(x: number, y: number, label: string, o: TextOptions = {}): string {
  const size = o.size ?? 13;
  const runs = parseRuns(label, o.auto ?? true);
  if (runs.length === 0) return "";
  const base = baselineFor(y, size, o.valign ?? "baseline");
  const a: Record<string, AttrValue> = {
    x,
    y: base,
    "font-size": size,
    "text-anchor": o.anchor && o.anchor !== "start" ? o.anchor : undefined,
    "font-weight": o.bold ? "bold" : undefined,
    "font-style": o.italic ? "italic" : undefined,
    fill: o.fill && o.fill !== "#000" ? o.fill : undefined,
    transform: o.rotate ? `rotate(${num(o.rotate)} ${num(x)} ${num(base)})` : undefined,
  };
  if (o.halo) {
    a["stroke"] = "#fff";
    a["stroke-width"] = 3;
    a["stroke-linejoin"] = "round";
    a["paint-order"] = "stroke";
  }
  const only = runs[0]!;
  if (runs.length === 1 && only.shift === 0 && !only.italic) return `<text${attrs(a)}>${xml(only.text)}</text>`;
  // Runs become tspans; a script run is shifted with `dy` and the next run shifts back.
  const small = size * 0.7;
  const offsetOf = (shift: Run["shift"]) => (shift === 1 ? -size * 0.38 : shift === -1 ? size * 0.2 : 0);
  let current = 0;
  let body = "";
  for (const r of runs) {
    const target = offsetOf(r.shift);
    const dy = target - current;
    current = target;
    body += el(
      "tspan",
      {
        dy: dy !== 0 ? dy : undefined,
        "font-size": r.shift !== 0 ? small : undefined,
        "font-style": r.italic && !o.italic ? "italic" : undefined,
      },
      xml(r.text),
    );
  }
  return `<text${attrs(a)}>${body}</text>`;
}

/** Greedy word wrap of label text to `maxWidth` px; never more than `maxLines` lines. */
export function wrap(label: string, maxWidth: number, size: number, bold = false, maxLines = 3): string[] {
  const words = label.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const candidate = line ? `${line} ${w}` : w;
    if (!line || textWidth(candidate, size, bold, false) <= maxWidth) {
      line = candidate;
    } else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = `${kept[maxLines - 1]} ${lines.slice(maxLines).join(" ")}`;
  return kept;
}

/** Wrapped lines centred (or anchored) on `x`, the first line's top at `y`. */
export function textBlock(
  x: number,
  y: number,
  lines: readonly string[],
  o: TextOptions & { lineHeight?: number } = {},
): { svg: string; height: number } {
  const size = o.size ?? 13;
  const lh = o.lineHeight ?? size * 1.25;
  const svg = lines.map((line, i) => text(x, y + i * lh, line, { ...o, valign: "top" })).join("");
  return { svg, height: lines.length === 0 ? 0 : (lines.length - 1) * lh + size };
}
