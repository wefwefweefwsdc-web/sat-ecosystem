/**
 * A drawn figure becomes a file: a bold title above it and a note below ("Note: Figure not drawn
 * to scale."), the root `<svg>` with the spec it was drawn from tucked into `<metadata>` (so the
 * figure can be opened and edited again), and the base64 `data:` URL an `<img>` points at.
 *
 * No Node or DOM API beyond TextEncoder/TextDecoder: this runs in Bun and in the browser alike.
 */
import { bool, field, isObj, LIMITS, str, type Obj } from "./read";
import { num as px, xml } from "./svg";
import { FONT, textBlock, wrap } from "./text";
import { TITLE_SIZE, type Drawn } from "./common";

export const NOT_TO_SCALE = "Note: Figure not drawn to scale.";
const NOTE_SIZE = 12;
/** The `<metadata>` id that marks an SVG as one of ours. */
export const SPEC_ID = "sat-figure";
export const SPEC_VERSION = 1;
export const ALT_MAX = 400;

export function readTitle(o: Obj): string {
  return str(field(o, "title", "heading", "chart_title"), LIMITS.title);
}

export function readNote(o: Obj): string {
  const note = str(field(o, "note", "footnote", "source"), LIMITS.title);
  if (note) return note;
  return bool(field(o, "not_to_scale", "not_drawn_to_scale"), false) ? NOT_TO_SCALE : "";
}

/** `d` with its title centred above it and its note centred below it. */
export function framed(d: Drawn, title: string, note: string): Drawn {
  if (!title && !note) return d;
  const W = d.width;
  const titleLines = title ? wrap(title, W - 16, TITLE_SIZE, true, 3) : [];
  const t = textBlock(W / 2, 6, titleLines, { size: TITLE_SIZE, bold: true, anchor: "middle", auto: false });
  const top = titleLines.length ? 6 + t.height + 10 : 0;
  const noteLines = note ? wrap(note, W - 16, NOTE_SIZE, false, 3) : [];
  const n = textBlock(W / 2, top + d.height + 8, noteLines, { size: NOTE_SIZE, anchor: "middle", auto: false });
  const height = top + d.height + (noteLines.length ? 8 + n.height + 6 : 0);
  const body = t.svg + (top ? `<g transform="translate(0 ${px(top)})">${d.body}</g>` : d.body) + n.svg;
  return { width: W, height: Math.ceil(height), body, defs: d.defs };
}

/**
 * The description an `<img alt>` carries: plain words, nothing the question HTML's own
 * processing could act on (`$` math, `|` tables, `\` commands) and nothing an attribute must
 * escape, at most `ALT_MAX` characters.
 */
/**
 * The two noncharacters XML also forbids. Built from char codes, not written as `\u` escapes:
 * some editors and tools turn those escapes into the invisible characters themselves.
 */
const NONCHAR = new RegExp(`[${String.fromCharCode(0xfffe, 0xffff)}]`, "g");

export function cleanAlt(s: string): string {
  const t = s
    .replace(/<=|\\le(?:q)?(?![a-zA-Z])/g, "≤")
    .replace(/>=|\\ge(?:q)?(?![a-zA-Z])/g, "≥")
    .replace(/</g, " less than ")
    .replace(/>/g, " greater than ")
    .replace(/&/g, " and ")
    .replace(/"/g, "'")
    .replace(/[$|\\`]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(NONCHAR, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length <= ALT_MAX) return t;
  const cut = t.slice(0, ALT_MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > ALT_MAX * 0.7 ? cut.slice(0, space) : cut}…`;
}

/** Characters XML 1.0 forbids outright; a label carrying one would leave a broken image. */
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;

/**
 * The complete SVG document for a framed figure, with the spec (already serialized, so nothing
 * the drawing did to its copy can leak in) embedded for editing later.
 */
export function svgDocument(d: Drawn, specJson: string, alt: string): string {
  const meta = xml(`{"v":${SPEC_VERSION},"spec":${specJson}}`);
  const w = Math.max(1, Math.ceil(d.width));
  const h = Math.max(1, Math.ceil(d.height));
  const doc =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ` +
    `font-family="${xml(FONT)}" font-size="13" role="img" aria-label="${xml(alt)}">` +
    `<metadata id="${SPEC_ID}">${meta}</metadata>` +
    (d.defs ? `<defs>${d.defs}</defs>` : "") +
    `<rect width="${w}" height="${h}" fill="#fff"/>` +
    d.body +
    `</svg>`;
  return doc.replace(NOT_XML, "").replace(NONCHAR, "");
}

/* ───────────────────────────── base64 ───────────────────────────── */

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

export function base64Encode(bytes: Uint8Array): string {
  const parts: string[] = [];
  let chunk = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    chunk += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
    if (chunk.length >= 8192) {
      parts.push(chunk);
      chunk = "";
    }
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    chunk += `${B64[(n >> 18) & 63]!}${B64[(n >> 12) & 63]!}==`;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    chunk += `${B64[(n >> 18) & 63]!}${B64[(n >> 12) & 63]!}${B64[(n >> 6) & 63]!}=`;
  }
  parts.push(chunk);
  return parts.join("");
}

/** The bytes of a base64 string, or null when it is not base64. */
export function base64Decode(s: string): Uint8Array | null {
  const clean = s.replace(/\s+/g, "").replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let j = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean.charCodeAt(i);
    const v = c < 128 ? B64_INDEX[c]! : -1;
    if (v < 0) return null;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[j++] = (acc >> bits) & 255;
    }
  }
  return out.subarray(0, j);
}

export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${base64Encode(new TextEncoder().encode(svg))}`;
}

/* ───────────────────────────── reading back ───────────────────────────── */

const DATA_URL = /^data:image\/svg\+xml((?:;[^,;]*)*),/i;

/** True for an image `src` that may be one of our figures (an SVG data URL). */
export function isSvgDataUrl(src: string): boolean {
  return DATA_URL.test(src.trim());
}

function unxml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * The spec a figure was drawn from, read back out of its SVG or its `data:` URL; null for any
 * image that is not one of ours.
 */
export function decodeFigureSpec(src: string): Obj | null {
  let svg = src.trim();
  const m = DATA_URL.exec(svg);
  if (m) {
    const payload = svg.slice(m[0].length);
    if (/;base64/i.test(m[1] ?? "")) {
      const bytes = base64Decode(payload);
      if (!bytes) return null;
      try {
        svg = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        return null;
      }
    } else {
      try {
        svg = decodeURIComponent(payload);
      } catch {
        return null;
      }
    }
  }
  const meta = new RegExp(`<metadata id="${SPEC_ID}">([\\s\\S]*?)</metadata>`).exec(svg);
  if (!meta) return null;
  try {
    const parsed: unknown = JSON.parse(unxml(meta[1] ?? ""));
    if (!isObj(parsed) || parsed["v"] !== SPEC_VERSION || !isObj(parsed["spec"])) return null;
    return parsed["spec"];
  } catch {
    return null;
  }
}
