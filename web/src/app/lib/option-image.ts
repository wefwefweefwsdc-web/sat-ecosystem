/**
 * The size an editor picked for an answer option's image (25%, 50%, … in the question editor).
 *
 * Unset keeps the old 320px cap (Tailwind's `max-w-xs`), so every question saved before the
 * size was stored renders exactly as it did. A chosen size is a share of the option's column,
 * never wider than it. Anything that is not `NN%` or `NNNpx` is treated as unset, because the
 * value is inlined into CSS — the print sheet writes it into raw HTML.
 */
const WIDTH = /^(\d{1,3}%|\d{1,4}px)$/;

export function optionImageWidth(width: string | null | undefined): string | null {
  return width && WIDTH.test(width) ? width : null;
}

export function optionImageStyle(width: string | null | undefined): Record<string, string> {
  const w = optionImageWidth(width);
  return w ? { width: w, 'max-width': '100%', height: 'auto' } : { 'max-width': '20rem' };
}
