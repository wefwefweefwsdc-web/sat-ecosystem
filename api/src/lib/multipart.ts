/**
 * A multipart/form-data reader that matches Starlette's, byte for byte.
 *
 * WHY THIS EXISTS. Bun 1.3.14's `Request.formData()` derives `File.type` from the *filename
 * extension* and throws the part's declared `Content-Type` header away:
 *
 *     declared image/png, named a.bin   -> File.type "application/octet-stream"
 *     declared text/plain, named a.png  -> File.type "image/png"      <- the dangerous inverse
 *     declared image/webp, named a.wav  -> File.type "audio/x-wav"
 *     declared image/png, named noext   -> File.type ""
 *
 * `POST /uploads/image` gates on the declared type, so on Bun it both refused uploads the old
 * backend accepted and accepted ones it refused. There is no way to recover the real header
 * from a `File`, so the body is parsed here instead.
 *
 * WHAT IT REPRODUCES. The oracle is `backend/.venv/Lib/site-packages/` — Starlette's
 * `MultiPartParser` over `python_multipart`'s state machine — and every rule below was
 * re-confirmed against the running FastAPI server with hand-built bodies:
 *
 *   - The part's `Content-Type` is the raw header value. Leading SPACEs (0x20 only, never a
 *     TAB) are dropped; nothing else is. Parameters stay attached and the case is untouched,
 *     so `image/svg+xml; charset=utf-8` slips past a `== "image/svg+xml"` test, a trailing
 *     space does the same, and `IMAGE/PNG` fails a `startswith("image/")` test.
 *   - A repeated `Content-Type` resolves to the FIRST; a repeated `Content-Disposition` to
 *     the LAST. (`Headers.get` vs. the parser's own last-write-wins attribute.)
 *   - A part is a file iff `Content-Disposition` carries a `filename` parameter. `filename=""`
 *     still counts. No `name` parameter at all is an error, not a skipped part.
 *   - The body must open with `--boundary` — python_multipart tolerates no preamble — and
 *     CRLF is mandatory throughout. An epilogue after the closing `--boundary--` is discarded.
 *   - A delimiter is `CRLF--boundary` followed by CRLF or `--`. Anything else after it,
 *     transport padding included, is ordinary data.
 *   - A truncated body is not an error: the unterminated part is silently dropped, because
 *     `MultipartParser.finalize()` is a no-op.
 *
 * Failures come in the two flavours FastAPI puts on the wire, and nothing else:
 *   - `MultiPartException` -> 400 with its own message as the detail (`formError` below).
 *   - `MultipartParseError` -> escapes Starlette entirely and is caught by the blanket
 *     `except Exception` in `fastapi/routing.py`, so every syntax failure, whatever its
 *     internal message, becomes 400 "There was an error parsing the body" (`parseError`).
 */
import { ApiError } from "./errors";

/** One entry of Starlette's `FormData`, which holds `str | UploadFile` against each key. */
export type FormEntry =
  | { readonly kind: "field"; readonly name: string; readonly value: string }
  | {
      readonly kind: "file";
      readonly name: string;
      readonly filename: string;
      /** The declared `Content-Type`, verbatim — `null` when the part carried no such header. */
      readonly type: string | null;
      readonly bytes: Uint8Array;
    };

/** Starlette's `MultiPartException`: FastAPI answers 400 and echoes the message. */
const formError = (message: string) => new ApiError(400, message);

/** Everything python_multipart rejects collapses to one generic 400 upstream. */
const parseError = () => new ApiError(400, "There was an error parsing the body");

const CR = 0x0d;
const LF = 0x0a;
const HYPHEN = 0x2d;
const SPACE = 0x20;
const COLON = 0x3a;

const MAX_FILES = 1000;
const MAX_FIELDS = 1000;
const MAX_PART_SIZE = 1024 * 1024; // non-file parts only; a file part is unbounded here
const MAX_HEADER_COUNT = 8;
const MAX_HEADER_SIZE = 4096 + 128;
const MAX_BOUNDARY_LENGTH = 256;

/** python_multipart's TOKEN_CHARS — the only bytes allowed in a part's header name. */
const TOKEN_CHARS = new Set(
  Array.from(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&'*+-.^_`|~",
    (ch) => ch.charCodeAt(0),
  ),
);

/**
 * Python's whitespace for `str.strip()` restricted to latin-1, which is the only range a
 * header can produce. Deliberately not `String.prototype.trim`, whose set is wider.
 */
const PY_SPACE = new Set(
  Array.from("\t\n\v\f\r \u001c\u001d\u001e\u001f\u0085\u00a0"),
);

function pyStrip(s: string, left = true, right = true): string {
  let a = 0;
  let b = s.length;
  if (left) while (a < b && PY_SPACE.has(s[a]!)) a++;
  if (right) while (b > a && PY_SPACE.has(s[b - 1]!)) b--;
  return s.slice(a, b);
}

/** `str[start:end]` including Python's negative-index rules, which `_parseparam` relies on. */
function pySlice(s: string, start: number, end: number): string {
  const n = s.length;
  const a = start < 0 ? Math.max(n + start, 0) : Math.min(start, n);
  const b = end < 0 ? Math.max(n + end, 0) : Math.min(end, n);
  return b <= a ? "" : s.slice(a, b);
}

/** `str.find(sub, start, end)` — an index into the whole string, or -1. */
function pyFind(s: string, sub: string, start: number, end?: number): number {
  const n = s.length;
  const a = start < 0 ? Math.max(n + start, 0) : Math.min(start, n);
  const b =
    end === undefined ? n : end < 0 ? Math.max(n + end, 0) : Math.min(end, n);
  if (b < a) return -1;
  const found = s.slice(a, b).indexOf(sub);
  return found === -1 ? -1 : found + a;
}

/** `str.count(sub, start, end)` — non-overlapping. */
function pyCount(s: string, sub: string, start: number, end: number): number {
  const segment = pySlice(s, start, end);
  let n = 0;
  for (let i = segment.indexOf(sub); i !== -1; i = segment.indexOf(sub, i + sub.length))
    n++;
  return n;
}

/**
 * python_multipart's `_parseparam`, vendored there from the standard library's email
 * package: split on `;`, but never on one inside a double-quoted run.
 */
function parseParam(value: string): string[] {
  const s = ";" + value;
  const plist: string[] = [];
  let start = 0;
  while (pyFind(s, ";", start) === start) {
    start += 1;
    let end = pyFind(s, ";", start);
    let ind = start;
    let diff = 0;
    while (end > 0) {
      diff += pyCount(s, '"', ind, end) - pyCount(s, '\\"', ind, end);
      if (diff % 2 === 0) break;
      const nextInd = pyFind(s, ";", end + 1);
      end = ind;
      ind = nextInd;
    }
    if (end < 0) end = s.length;
    const eq = pyFind(s, "=", start, end);
    const f =
      eq === -1
        ? pySlice(s, start, end)
        : pyStrip(pySlice(s, start, eq), false, true).toLowerCase() +
          "=" +
          pyStrip(pySlice(s, eq + 1, end), true, false);
    plist.push(pyStrip(f));
    start = end;
  }
  return plist;
}

/**
 * python_multipart's `parse_options_header`. Two quirks the callers depend on:
 * the type is lower-cased ONLY when the header carries no `;`, so
 * `Multipart/Form-Data; boundary=x` fails Starlette's `== "multipart/form-data"` test and
 * the body is never parsed at all; and RFC 5987 `key*=` parameters are skipped outright.
 */
export function parseOptionsHeader(
  value: string | null | undefined,
): [string, Map<string, string>] {
  if (!value) return ["", new Map()];
  if (!value.includes(";")) return [pyStrip(value.toLowerCase()), new Map()];

  const [ctype = "", ...segments] = parseParam(value);
  const options = new Map<string, string>();
  for (const segment of segments) {
    const eq = segment.indexOf("=");
    const key = eq === -1 ? segment : segment.slice(0, eq);
    let val = eq === -1 ? "" : segment.slice(eq + 1);
    if (key.includes("*")) continue;
    if (val.length >= 2 && val.startsWith('"') && val.endsWith('"'))
      val = val.slice(1, -1).split("\\\\").join("\\").split('\\"').join('"');
    // An IE6 workaround kept for compatibility: a full Windows path is reduced to its last
    // segment. `val[1:3] == ":\"` catches `C:\…`, `val[:2] == "\\"` a UNC path.
    if (key === "filename" && (val.slice(1, 3) === ":\\" || val.slice(0, 2) === "\\\\"))
      val = val.split("\\").pop()!;
    options.set(key, val);
  }
  return [ctype, options];
}

/**
 * Bytes to a string one code unit per byte — true ISO-8859-1, which is what Python means by
 * "latin-1". `TextDecoder("latin1")` is NOT this: the WHATWG label resolves to windows-1252,
 * which remaps 0x80-0x9F.
 */
function latin1(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = "";
  for (let i = start; i < end; i += 8192)
    out += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, end)));
  return out;
}

function latin1Bytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** Starlette's `_user_safe_decode`: the declared charset, falling back to latin-1. */
function userSafeDecode(bytes: Uint8Array, charset: string): string {
  try {
    // Bun types the label as a closed union; Python takes any codec name and falls back
    // to latin-1 on LookupError, which is exactly what an unknown label does here.
    const label = charset as ConstructorParameters<typeof TextDecoder>[0];
    return new TextDecoder(label, { fatal: true }).decode(bytes);
  } catch {
    return latin1(bytes);
  }
}

/** The same, for a value that already came back from the latin-1 header string. */
const decodeOption = (value: string, charset: string) =>
  userSafeDecode(latin1Bytes(value), charset);

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from: number): number {
  const hay = Buffer.from(haystack.buffer, haystack.byteOffset, haystack.byteLength);
  return hay.indexOf(Buffer.from(needle.buffer, needle.byteOffset, needle.byteLength), from);
}

function startsWith(body: Uint8Array, prefix: Uint8Array, at: number): boolean {
  if (at + prefix.length > body.length) return false;
  for (let i = 0; i < prefix.length; i++) if (body[at + i] !== prefix[i]) return false;
  return true;
}

/**
 * The multipart scanner. `boundary` is the raw parameter value; the delimiter the state
 * machine actually hunts for is `CRLF--<boundary>`.
 */
function parseMultipart(
  boundary: string,
  body: Uint8Array,
  charset: string,
): FormEntry[] {
  if (boundary.length > MAX_BOUNDARY_LENGTH) throw parseError();
  const delim = latin1Bytes("\r\n--" + boundary);
  const opening = delim.subarray(2); // `--<boundary>`, which the body must lead with

  if (!startsWith(body, opening, 0)) throw parseError();
  let i = opening.length;

  // `--boundary--` with nothing between: a well-formed message carrying no parts at all.
  if (body[i] === HYPHEN) {
    if (body[i + 1] !== HYPHEN) throw parseError();
    return [];
  }
  if (body[i] !== CR || body[i + 1] !== LF) throw parseError();
  i += 2;

  const entries: FormEntry[] = [];
  let files = 0;
  let fields = 0;

  for (;;) {
    let contentDisposition: string | null = null;
    let contentType: string | null = null;
    let headerCount = 0;

    // ---- the part's headers ----
    for (;;) {
      if (i >= body.length) throw parseError();
      if (body[i] === CR) {
        // A CR where a header name would start is the blank line that ends the headers.
        if (body[i + 1] !== LF) throw parseError();
        i += 2;
        break;
      }
      if (++headerCount > MAX_HEADER_COUNT) throw parseError();

      const colon = indexOfBytes(body, Uint8Array.of(COLON), i);
      if (colon === -1) throw parseError();
      if (colon === i) throw parseError(); // a 0-length header name
      let size = colon - i + 1;
      if (size > MAX_HEADER_SIZE) throw parseError();
      for (let k = i; k < colon; k++)
        if (!TOKEN_CHARS.has(body[k]!)) throw parseError();
      const name = latin1(body, i, colon).toLowerCase();

      // Leading SPACEs are skipped one at a time and counted against the header's size
      // budget; a TAB is not whitespace here and stays in the value.
      i = colon + 1;
      while (body[i] === SPACE) {
        i++;
        if (++size > MAX_HEADER_SIZE) throw parseError();
      }

      const cr = indexOfBytes(body, Uint8Array.of(CR), i);
      if (cr === -1) throw parseError();
      size += cr - i;
      if (size > MAX_HEADER_SIZE) throw parseError();
      if (body[cr + 1] !== LF) throw parseError();
      const value = latin1(body, i, cr);
      i = cr + 2;

      // The parser overwrites its content-disposition attribute, so the last one wins;
      // the content type is read back through Headers.get, so the first one wins.
      if (name === "content-disposition") contentDisposition = value;
      else if (name === "content-type" && contentType === null) contentType = value;
    }

    const [, options] = parseOptionsHeader(contentDisposition);
    const rawName = options.get("name");
    if (rawName === undefined)
      throw formError('The Content-Disposition header field "name" must be provided.');
    const rawFilename = options.get("filename");
    const isFile = rawFilename !== undefined;
    if (isFile) {
      if (++files > MAX_FILES)
        throw formError(`Too many files. Maximum number of files is ${MAX_FILES}.`);
    } else if (++fields > MAX_FIELDS) {
      throw formError(`Too many fields. Maximum number of fields is ${MAX_FIELDS}.`);
    }

    // ---- the part's body: scan forward for the next real delimiter ----
    let scan = i;
    let dataEnd = -1;
    let closing = false;
    for (;;) {
      const p = indexOfBytes(body, delim, scan);
      if (p === -1) break;
      const after = p + delim.length;
      if (body[after] === CR) {
        if (body[after + 1] === LF) {
          dataEnd = p;
          i = after + 2;
          break;
        }
        // A CR that is not followed by LF is reconsidered as data from that point on.
        scan = after + 1;
      } else if (body[after] === HYPHEN) {
        if (body[after + 1] === HYPHEN) {
          dataEnd = p;
          closing = true;
          break;
        }
        scan = after + 1;
      } else {
        // Transport padding, or anything else: this was never a delimiter.
        scan = after;
      }
    }
    // `finalize()` does not check that the message ended cleanly, so an unterminated part
    // simply never fires its end callback and never reaches the form.
    if (dataEnd === -1) return entries;

    const bytes = body.slice(i, dataEnd);
    if (isFile) {
      entries.push({
        kind: "file",
        name: decodeOption(rawName, charset),
        filename: decodeOption(rawFilename, charset),
        type: contentType,
        bytes,
      });
    } else {
      // The 1 MB cap is charged to non-file parts only; a file part is spooled to disk.
      if (bytes.length > MAX_PART_SIZE)
        throw formError(
          `Part exceeded maximum size of ${Math.trunc(MAX_PART_SIZE / 1024)}KB.`,
        );
      entries.push({
        kind: "field",
        name: decodeOption(rawName, charset),
        value: userSafeDecode(bytes, charset),
      });
    }

    if (closing) return entries; // the epilogue, if any, is discarded
  }
}

/**
 * `urllib.parse.unquote_plus` over a latin-1 string: `+` becomes a space, then each run of
 * `%XX` escapes is decoded as UTF-8 with U+FFFD for anything invalid. Text outside the
 * escapes is passed through untouched, which is why a raw UTF-8 byte in the body survives as
 * two latin-1 characters while its percent-encoded form does not.
 */
function unquotePlus(value: string): string {
  const s = value.split("+").join(" ");
  if (!s.includes("%")) return s;
  let out = "";
  let i = 0;
  const decoder = new TextDecoder("utf-8");
  while (i < s.length) {
    if (s[i] !== "%" || !/^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      out += s[i];
      i++;
      continue;
    }
    const run: number[] = [];
    while (s[i] === "%" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      run.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 3;
    }
    out += decoder.decode(Uint8Array.from(run));
  }
  return out;
}

/**
 * Starlette's urlencoded branch. Note it decodes with latin-1 and never with the declared
 * charset — only the `%XX` escapes go through UTF-8, inside `unquote_plus`.
 */
function parseUrlEncoded(body: Uint8Array): FormEntry[] {
  const entries: FormEntry[] = [];
  let fields = 0;
  for (const segment of latin1(body).split("&")) {
    if (segment === "") continue; // a stray `&` is skipped, not an error
    const eq = segment.indexOf("=");
    const rawName = eq === -1 ? segment : segment.slice(0, eq);
    const rawValue = eq === -1 ? "" : segment.slice(eq + 1);
    if (rawName.length + rawValue.length > MAX_PART_SIZE)
      throw formError(
        `Field exceeded maximum size of ${Math.trunc(MAX_PART_SIZE / 1024)}KB.`,
      );
    if (++fields > MAX_FIELDS)
      throw formError(`Too many fields. Maximum number of fields is ${MAX_FIELDS}.`);
    entries.push({
      kind: "field",
      name: unquotePlus(rawName),
      value: unquotePlus(rawValue),
    });
  }
  return entries;
}

/**
 * `starlette.requests.Request.form()`. A content type that is neither multipart nor
 * urlencoded yields an empty form rather than an error — which is how a JSON body reaches a
 * `File()` parameter as "field required" rather than as a parse failure.
 */
export function parseFormData(
  contentTypeHeader: string | null | undefined,
  body: Uint8Array,
): FormEntry[] {
  const [type, params] = parseOptionsHeader(contentTypeHeader);
  if (type === "multipart/form-data") {
    const boundary = params.get("boundary");
    if (boundary === undefined) throw formError("Missing boundary in multipart.");
    return parseMultipart(boundary, body, params.get("charset") ?? "utf-8");
  }
  if (type === "application/x-www-form-urlencoded") return parseUrlEncoded(body);
  return [];
}

/** `form[name]` on Starlette's multi-dict: the last entry under that key, or undefined. */
export function lastEntry(entries: FormEntry[], name: string): FormEntry | undefined {
  for (let i = entries.length - 1; i >= 0; i--)
    if (entries[i]!.name === name) return entries[i];
  return undefined;
}
