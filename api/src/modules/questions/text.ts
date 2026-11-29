/**
 * The words a pupil actually sees in a stored HTML fragment, for previews: tags become spaces,
 * the handful of entities the rich-text editor writes are decoded, whitespace is collapsed.
 * Not a sanitiser - nothing it returns is ever rendered as HTML.
 */

/**
 * The tags the rich-text editor and the importers write, and nothing else. A plain `<[^>]*>` also
 * ate the text between an inequality's `<` and a later `>` - imported and OCR text stores them raw,
 * so "x < 25 and x > 2" lost "25 and x". A tag here is a known name followed by nothing, or by
 * attributes (which always carry an `=`), so "x<b and b>0" is left alone too.
 *
 * One string for JavaScript and for Postgres (flags `gi` on both sides): explicit whitespace, no
 * `\b`/`\s`, whose meanings the two engines do not share.
 */
const TAG_NAMES =
  "a|b|blockquote|br|caption|center|code|col|colgroup|del|div|em|figcaption|figure|font|h[1-6]|hr|i|" +
  "img|ins|label|li|mark|ol|p|pre|s|section|small|span|strike|strong|sub|sup|table|tbody|td|tfoot|th|" +
  "thead|tr|u|ul";
export const TAG_PATTERN = `</?(?:${TAG_NAMES})(?:[ \t\n\r\f][^<>]*=[^<>]*)?[ \t\n\r\f]*/?>`;
const TAG = new RegExp(TAG_PATTERN, "gi");

/** `&amp;` last, so `&amp;lt;` decodes to the text `&lt;` and not on to `<`. */
const ENTITIES: [RegExp, string][] = [
  [/&nbsp;|&#160;/g, " "],
  [/&lt;/g, "<"],
  [/&gt;/g, ">"],
  [/&quot;/g, '"'],
  [/&#39;|&#x27;/g, "'"],
  [/&amp;/g, "&"],
];

export function plainText(html: unknown): string {
  if (typeof html !== "string") return "";
  let text = html.replace(TAG, " ");
  for (const [entity, char] of ENTITIES) text = text.replace(entity, char);
  return text.replace(/\s+/g, " ").trim();
}
