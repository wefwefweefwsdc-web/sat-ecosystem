/**
 * `panel` — several figures in a grid, each under a caption: four graphs labelled A to D in a
 * question stem, or two solids side by side. Captions default to A, B, C… when there is more
 * than one figure. A panel cannot hold another panel.
 *
 * Answer choices that are graphs are not a panel: each option carries its own figure.
 */
import { arr, bool, field, isObj, LIMITS, obj, optNum, pick, SpecError, str, width as readWidth, type Obj } from "../read";
import { clamp, num as px } from "../svg";
import { text } from "../text";
import { type Ctx, type Rendered } from "../common";

/** Draws one cell's figure (title and note included) at about `width` px. */
export type CellRenderer = (spec: Obj, ctx: Ctx, width: number) => Rendered;

const GAP = 18;
const CAPTION = 14;

export function renderPanel(o: Obj, ctx: Ctx, dfltWidth: number | undefined, cell: CellRenderer): Rendered {
  const list = arr(field(o, "items", "figures", "panels", "cells", "graphs"), "items", LIMITS.panelItems);
  if (list.length === 0) throw new SpecError(`items is empty; give each figure as {"label": "A", "figure": {"type": "graph", ...}}`);
  const n = list.length;
  const colsRaw = optNum(field(o, "columns", "cols", "per_row"), "columns");
  const cols = clamp(Math.round(colsRaw ?? (n === 4 ? 2 : Math.min(n, 3))), 1, Math.min(n, 4));
  const W = readWidth(o, dfltWidth ?? Math.min(760, cols * 270 + (cols - 1) * GAP), 200, 760);
  const cellW = Math.floor((W - (cols - 1) * GAP) / cols);
  const lettered = bool(field(o, "letters", "lettered", "show_captions"), n > 1);
  const below = pick(field(o, "caption_position", "label_position", "captions_at"), ["above", "below"], "above", { top: "above", bottom: "below", under: "below" }) === "below";

  const cells = list.map((it, i) => {
    const path = `items[${i}]`;
    const io = obj(it, path);
    const nested = field(io, "figure", "spec", "graph", "content");
    if (nested !== undefined && !isObj(nested)) throw new SpecError(`${path}.figure must be a figure object with its own "type"`);
    const spec: Obj = isObj(nested) ? nested : io;
    if (field(spec, "type", "figure_type", "kind") === undefined) throw new SpecError(`${path} needs a "figure": a figure object with its own "type"`);
    const capRaw = isObj(nested) ? field(io, "label", "caption", "name", "letter") : field(io, "caption", "letter");
    const caption = capRaw === false ? "" : capRaw !== undefined ? str(capRaw, 60) : lettered ? String.fromCharCode(65 + i) : "";
    let r: Rendered;
    try {
      r = cell(spec, { id: `${ctx.id}${i}` }, cellW);
    } catch (e) {
      if (e instanceof SpecError) throw new SpecError(`${path}${isObj(nested) ? ".figure" : ""}: ${e.message}`);
      throw e;
    }
    // A cell wider than its column (its own "width" said so) is shrunk to fit.
    const k = r.width > cellW ? cellW / r.width : 1;
    return { r, caption, k, w: r.width * k, h: r.height * k };
  });

  const capH = cells.some((c) => c.caption) ? CAPTION + 8 : 0;
  let body = "";
  let defs = "";
  let y = 0;
  for (let row = 0; row * cols < n; row++) {
    const inRow = cells.slice(row * cols, row * cols + cols);
    const rowH = Math.max(...inRow.map((c) => c.h));
    inRow.forEach((c, j) => {
      const left = j * (cellW + GAP);
      const fx = left + (cellW - c.w) / 2;
      const fy = y + (below ? 0 : capH);
      const scale = c.k < 1 ? ` scale(${px(c.k)})` : "";
      body += `<g transform="translate(${px(fx)} ${px(fy)})${scale}">${c.r.body}</g>`;
      defs += c.r.defs;
      if (c.caption) {
        const cy = below ? y + rowH + 6 : y;
        body += text(left + cellW / 2, cy, c.caption, { size: CAPTION, bold: true, anchor: "middle", valign: "top", auto: false });
      }
    });
    y += rowH + capH + GAP;
  }
  const height = Math.ceil(y - GAP);
  // Each cell's alt is already a sentence or more, ending in its own full stop.
  const alt = `${n === 1 ? "One figure" : `${n} figures`}. ${cells.map((c) => (c.caption ? `${c.caption}: ${c.r.alt}` : c.r.alt)).join(" ")}`;
  return { width: W, height, body, defs, alt };
}
