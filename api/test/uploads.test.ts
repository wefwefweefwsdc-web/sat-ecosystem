/**
 * There is no backend/tests/test_uploads.py — the FastAPI upload route ships untested — so this
 * file is new coverage, written against the behaviour observed on the running FastAPI server and
 * then pinned here.
 *
 * Most of it is not about images at all. `POST /uploads/image` branches on the Content-Type the
 * client *declared* for the part, which means the multipart reader is part of the contract: what
 * counts as a file, which of two repeated headers wins, and which malformed bodies are a 400 with
 * a message versus a 422 about a missing field. Bun's own `Request.formData()` gets the first of
 * those wrong — it replaces the declared type with one guessed from the filename extension — so
 * `lib/multipart.ts` parses the body by hand and these tests are what hold it to the oracle.
 *
 * Every expectation below was fired at the live FastAPI server first; where a case looks like a
 * bug (a trailing space defeating the SVG gate, transport padding landing in the payload), the
 * comment says so and the expectation still matches Python.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { app, authHeaders, cleanup, testAdmin, testStudent, tokenFor } from "./helpers";
import { resetRateLimit } from "../src/middleware/rateLimit";

let adminToken: string;
let studentToken: string;

beforeEach(async () => {
  await cleanup();
  adminToken = await tokenFor(await testAdmin());
  studentToken = await tokenFor(await testStudent());
});

afterAll(cleanup);

const B = "BND";
const CRLF = "\r\n";

/** A latin-1 string to bytes: one character, one byte — the encoding the wire actually uses. */
function bytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** The PNG signature plus four zero bytes: enough to satisfy the magic-byte table. */
const PNG = "\x89PNG\x00\x00\x00\x00";
const GIF = "GIF89a\x00\x00";
const RIFF = "RIFF\x00\x00\x00\x00";

/** One part, from a raw Content-Disposition and an optional Content-Type. */
function part(disposition: string, contentType: string | null, payload: string): string {
  const ct = contentType === null ? "" : `Content-Type: ${contentType}\r\n`;
  return `--${B}\r\nContent-Disposition: ${disposition}\r\n${ct}\r\n${payload}\r\n--${B}--\r\n`;
}

/** The ordinary case: one `file` part with a filename and a declared type. */
const filePart = (filename: string, contentType: string | null, payload = PNG) =>
  part(`form-data; name="file"; filename="${filename}"`, contentType, payload);

/** POST the raw body with a raw Content-Type header, as admin unless told otherwise. */
async function upload(
  body: string,
  contentType = `multipart/form-data; boundary=${B}`,
  token?: string,
) {
  resetRateLimit();
  const headers: Record<string, string> = { "content-type": contentType };
  const bearer = token === undefined ? adminToken : token;
  if (bearer !== "") Object.assign(headers, authHeaders(bearer));
  const res = await app.request("/api/v1/uploads/image", { method: "POST", headers, body: bytes(body) });
  return { status: res.status, body: (await res.json()) as any };
}

/** The `detail` of a 400, or the response itself when it was not a 400. */
const detailOf = (r: { status: number; body: any }) => (r.status === 400 ? r.body.detail : r);

/** The bytes back out of a `data:` URL, as the latin-1 string they went in as. */
const decode = (url: string) => Buffer.from(url.split(",")[1]!, "base64").toString("latin1");

describe("who may upload", () => {
  test("an anonymous caller gets 401 before the body is looked at", async () => {
    const r = await upload(filePart("a.png", "image/png"), undefined, "");
    expect(r.status).toBe(401);
  });

  test("a student gets 403", async () => {
    const r = await upload(filePart("a.png", "image/png"), undefined, studentToken);
    expect(r.status).toBe(403);
  });

  test("an admin gets the data URL", async () => {
    const r = await upload(filePart("a.png", "image/png"));
    expect(r.status).toBe(200);
    expect(r.body.url).toBe("data:image/png;base64,iVBORwAAAAA=");
  });
});

/**
 * The headline regression. Bun derives `File.type` from the filename extension rather than the
 * part's own Content-Type header, so both rows below came out inverted before `lib/multipart.ts`
 * existed: the .bin was refused and the .png was accepted.
 */
describe("the declared type decides, never the filename", () => {
  test("image/png named a.bin is an image", async () => {
    const r = await upload(filePart("a.bin", "image/png"));
    expect(r.status).toBe(200);
    expect(r.body.url).toBe("data:image/png;base64,iVBORwAAAAA=");
  });

  test("text/plain named a.png is not an image", async () => {
    const r = await upload(filePart("a.png", "text/plain"));
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe("File must be an image");
  });

  test("image/webp named a.wav is an image", async () => {
    const r = await upload(filePart("a.wav", "image/webp", RIFF));
    expect(r.status).toBe(200);
    expect(r.body.url).toBe("data:image/webp;base64,UklGRgAAAAA=");
  });

  test("a filename with no extension at all is still typed by its header", async () => {
    const r = await upload(filePart("noextension", "image/png"));
    expect(r.status).toBe(200);
  });

  test("a part with no Content-Type header has no type, so it is not an image", async () => {
    const r = await upload(filePart("a.png", null));
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe("File must be an image");
  });

  test("an empty Content-Type header is equally falsy", async () => {
    const r = await upload(filePart("a.png", ""));
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe("File must be an image");
  });
});

/**
 * Python compares the header value raw — no lowercasing, no rstrip, no parameter stripping — and
 * so does the port. Two of these read as bugs in the original and are reproduced anyway.
 */
describe("both gates are as literal as Python's", () => {
  test("IMAGE/PNG does not start with image/", async () => {
    const r = await upload(filePart("a.png", "IMAGE/PNG"));
    expect(detailOf(r)).toBe("File must be an image");
  });

  test("image/svg+xml is refused by name", async () => {
    const r = await upload(filePart("a.svg", "image/svg+xml", "<svg/>"));
    expect(detailOf(r)).toBe("SVG files are not allowed");
  });

  test("image/svg is refused too", async () => {
    const r = await upload(filePart("a.svg", "image/svg", "<svg/>"));
    expect(detailOf(r)).toBe("SVG files are not allowed");
  });

  // A parameter is kept on the value, so the `==` against the two bare names misses. The SVG
  // gate is bypassed; the bytes then fail the magic-byte table, which is the only reason this
  // is not an upload path for scripted SVG.
  test("a charset parameter slips past the SVG gate", async () => {
    const r = await upload(filePart("a.svg", "image/svg+xml; charset=utf-8", "<svg/>"));
    expect(detailOf(r)).toBe("Unsupported or invalid image format");
  });

  // Same hole, reached by a trailing space: the header value is never rstripped.
  test("a trailing space slips past the SVG gate", async () => {
    const r = await upload(filePart("a.svg", "image/svg+xml ", "<svg/>"));
    expect(detailOf(r)).toBe("Unsupported or invalid image format");
  });

  // Leading SPACE is the one thing the header parser does strip, so this one is caught.
  test("leading spaces are stripped, so the SVG gate still fires", async () => {
    const r = await upload(filePart("a.svg", "  image/svg+xml", "<svg/>"));
    expect(detailOf(r)).toBe("SVG files are not allowed");
  });

  // Only 0x20 is skipped — a TAB stays in the value, so it no longer starts with "image/".
  test("a TAB before the type is not stripped", async () => {
    const r = await upload(filePart("a.png", "\timage/png"));
    expect(detailOf(r)).toBe("File must be an image");
  });
});

describe("the mime in the URL comes from the bytes, not the header", () => {
  test("GIF bytes declared image/png come back as image/gif", async () => {
    const r = await upload(filePart("a.png", "image/png", GIF));
    expect(r.status).toBe(200);
    expect(r.body.url.startsWith("data:image/gif;base64,")).toBe(true);
  });

  // "RIFF" alone is the whole WebP test — the WEBP tag at offset 8 is never read — so a .wav
  // sent under an image type is accepted and mislabelled. Copied from Python deliberately.
  test("a RIFF container that is really a wav is labelled image/webp", async () => {
    const wav = "RIFF\x24\x00\x00\x00WAVEfmt ";
    const r = await upload(filePart("a.png", "image/png", wav));
    expect(r.status).toBe(200);
    expect(r.body.url.startsWith("data:image/webp;base64,")).toBe(true);
  });

  test("bytes matching nothing are rejected", async () => {
    const r = await upload(filePart("a.png", "image/png", "not an image at all"));
    expect(detailOf(r)).toBe("Unsupported or invalid image format");
  });

  // Zero bytes reach the magic-byte check and fail it there; nothing reports emptiness.
  test("an empty file is an unsupported format, not an empty one", async () => {
    const r = await upload(filePart("a.png", "image/png", ""));
    expect(detailOf(r)).toBe("Unsupported or invalid image format");
  });
});

describe("the size bound", () => {
  test("exactly 5 MB is allowed", async () => {
    const payload = PNG + "\x00".repeat(5 * 1024 * 1024 - PNG.length);
    const r = await upload(filePart("a.png", "image/png", payload));
    expect(r.status).toBe(200);
  });

  test("one byte over is not", async () => {
    const payload = PNG + "\x00".repeat(5 * 1024 * 1024 + 1 - PNG.length);
    const r = await upload(filePart("a.png", "image/png", payload));
    expect(detailOf(r)).toBe("Image must be under 5 MB");
  });

  // The checks run in Python's order, so a big non-image is rejected for being a non-image.
  test("a 6 MB text file is rejected for its type, not its size", async () => {
    const payload = "x".repeat(6 * 1024 * 1024);
    const r = await upload(filePart("a.txt", "text/plain", payload));
    expect(detailOf(r)).toBe("File must be an image");
  });

  // The size cap in the multipart reader itself applies to non-file parts only, so a file part
  // well past 1 MB is never truncated on its way in.
  test("a file part is not subject to the 1 MB part limit", async () => {
    const payload = PNG + "\x00".repeat(2 * 1024 * 1024);
    const r = await upload(filePart("a.png", "image/png", payload));
    expect(r.status).toBe(200);
  });
});

describe("what the form reader calls a file", () => {
  // A part is a file iff Content-Disposition carries `filename`, however empty.
  test('filename="" still makes it a file', async () => {
    const r = await upload(filePart("", "image/png"));
    expect(r.status).toBe(200);
  });

  test("no filename makes it a plain field, and a field is not an UploadFile", async () => {
    const r = await upload(part('form-data; name="file"', "image/png", "whatever"));
    expect(r.status).toBe(422);
    expect(r.body.detail[0].type).toBe("value_error");
    expect(r.body.detail[0].msg).toBe("Value error, Expected UploadFile, received: <class 'str'>");
    expect(r.body.detail[0].input).toBe("whatever");
    expect(r.body.detail[0].ctx).toEqual({ error: {} });
  });

  test("a part named something else leaves `file` missing", async () => {
    const r = await upload(part('form-data; name="other"; filename="a.png"', "image/png", PNG));
    expect(r.status).toBe(422);
    expect(r.body.detail[0]).toEqual({
      type: "missing",
      loc: ["body", "file"],
      msg: "Field required",
      input: null,
    });
  });

  test("no name parameter is a 400 with Starlette's own message", async () => {
    const r = await upload(part('form-data; filename="a.png"', "image/png", PNG));
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe('The Content-Disposition header field "name" must be provided.');
  });

  test("no Content-Disposition header at all is the same 400", async () => {
    const raw = `--${B}\r\nContent-Type: image/png\r\n\r\n${PNG}\r\n--${B}--\r\n`;
    const r = await upload(raw);
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe('The Content-Disposition header field "name" must be provided.');
  });

  test("a second `file` part wins, because the form is a multi-dict", async () => {
    const raw =
      `--${B}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n` +
      `Content-Type: image/png\r\n\r\n${PNG}\r\n` +
      `--${B}\r\nContent-Disposition: form-data; name="file"; filename="b.gif"\r\n` +
      `Content-Type: image/gif\r\n\r\n${GIF}\r\n--${B}--\r\n`;
    const r = await upload(raw);
    expect(r.status).toBe(200);
    expect(r.body.url.startsWith("data:image/gif;base64,")).toBe(true);
  });
});

/**
 * Starlette builds the part's headers into its own `Headers` mapping, whose lookup returns on the
 * first match — while Content-Disposition is read from an attribute the parser overwrites. So the
 * two repeated headers disagree about which copy wins, and both are pinned here.
 */
describe("repeated part headers", () => {
  test("the first Content-Type wins", async () => {
    const raw =
      `--${B}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n` +
      `Content-Type: text/plain\r\nContent-Type: image/png\r\n\r\n${PNG}\r\n--${B}--\r\n`;
    expect(detailOf(await upload(raw))).toBe("File must be an image");
  });

  test("the first Content-Type wins in the other order too", async () => {
    const raw =
      `--${B}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n` +
      `Content-Type: image/png\r\nContent-Type: text/plain\r\n\r\n${PNG}\r\n--${B}--\r\n`;
    const r = await upload(raw);
    expect(r.status).toBe(200);
  });

  test("the last Content-Disposition wins", async () => {
    const raw =
      `--${B}\r\nContent-Disposition: form-data; name="other"\r\n` +
      `Content-Disposition: form-data; name="file"; filename="a.png"\r\n` +
      `Content-Type: image/png\r\n\r\n${PNG}\r\n--${B}--\r\n`;
    const r = await upload(raw);
    expect(r.status).toBe(200);
  });

  test("nine part headers exceed the limit and collapse to the generic parse error", async () => {
    const extra = Array.from({ length: 9 }, (_, i) => `X-Pad-${i}: v\r\n`).join("");
    const raw =
      `--${B}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n` +
      `Content-Type: image/png\r\n${extra}\r\n${PNG}\r\n--${B}--\r\n`;
    const r = await upload(raw);
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe("There was an error parsing the body");
  });
});

/** RFC 2231 and the old IE quirks, both of which python_multipart still implements. */
describe("Content-Disposition parameter syntax", () => {
  test("a Windows path in the filename is reduced to its basename", async () => {
    const r = await upload(filePart("C:\\x\\a.bin", "image/png"));
    expect(r.status).toBe(200);
  });

  test("a filename*= extended parameter is skipped, not preferred", async () => {
    const raw = part(
      `form-data; name="file"; filename="a.bin"; filename*=utf-8''b.png`,
      "image/png",
      PNG,
    );
    expect((await upload(raw)).status).toBe(200);
  });

  test("a quoted-pair inside a quoted value is unescaped", async () => {
    const r = await upload(part(`form-data; name="file"; filename="a\\"b.bin"`, "image/png", PNG));
    expect(r.status).toBe(200);
  });

  test("a semicolon inside a quoted value is not a separator", async () => {
    const r = await upload(part(`form-data; name="file"; filename="a;b.bin"`, "image/png", PNG));
    expect(r.status).toBe(200);
  });
});

/**
 * Two error flavours reach the wire and no others. Starlette's own `MultiPartException` is
 * answered 400 with its message; anything python_multipart raises escapes Starlette and is
 * caught by FastAPI's blanket handler, which says only "There was an error parsing the body".
 */
describe("malformed bodies", () => {
  const PARSE_ERROR = "There was an error parsing the body";

  test("LF line endings are not multipart", async () => {
    const raw = `--${B}\nContent-Disposition: form-data; name="file"; filename="a.png"\nContent-Type: image/png\n\n${PNG}\n--${B}--\n`;
    const r = await upload(raw);
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe(PARSE_ERROR);
  });

  test("a preamble before the first boundary is not tolerated", async () => {
    const r = await upload(`preamble text\r\n${filePart("a.png", "image/png")}`);
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe(PARSE_ERROR);
  });

  test("no boundary parameter is Starlette's own message", async () => {
    const r = await upload(filePart("a.png", "image/png"), "multipart/form-data");
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe("Missing boundary in multipart.");
  });

  // A media type alone is lowercased by the options parser, so this still matches and still
  // complains about the boundary.
  test("MULTIPART/FORM-DATA with no parameters is lowercased first", async () => {
    const r = await upload(filePart("a.png", "image/png"), "MULTIPART/FORM-DATA");
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe("Missing boundary in multipart.");
  });

  // With a parameter present the type keeps its case, so Starlette's `== b"multipart/form-data"`
  // misses and the body is never parsed as a form at all — hence a missing field, not an error.
  test("Multipart/Form-Data with a boundary is not recognised as a form", async () => {
    const r = await upload(filePart("a.png", "image/png"), `Multipart/Form-Data; boundary=${B}`);
    expect(r.status).toBe(422);
    expect(r.body.detail[0].type).toBe("missing");
  });

  test("a truncated body silently drops the unterminated part", async () => {
    const raw = `--${B}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n${PNG}`;
    const r = await upload(raw);
    expect(r.status).toBe(422);
    expect(r.body.detail[0].type).toBe("missing");
  });

  test("an epilogue after the closing delimiter is discarded", async () => {
    const r = await upload(`${filePart("a.png", "image/png")}trailing junk`);
    expect(r.status).toBe(200);
  });

  test("the CRLF after the closing delimiter is optional", async () => {
    const raw = `--${B}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n${PNG}\r\n--${B}--`;
    const r = await upload(raw);
    expect(r.status).toBe(200);
  });

  test("a JSON body is reported as a missing field, not as a bad form", async () => {
    resetRateLimit();
    const res = await app.request("/api/v1/uploads/image", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders(adminToken) },
      body: JSON.stringify({ file: "x" }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as any).detail[0].type).toBe("missing");
  });

  test("an urlencoded body is a form, so `file` arrives as a string", async () => {
    const r = await upload("file=hello+world", "application/x-www-form-urlencoded");
    expect(r.status).toBe(422);
    expect(r.body.detail[0].type).toBe("value_error");
    expect(r.body.detail[0].input).toBe("hello world");
  });

  test("a boundary longer than 256 bytes is refused", async () => {
    const long = "z".repeat(257);
    const raw = `--${long}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n${PNG}\r\n--${long}--\r\n`;
    const r = await upload(raw, `multipart/form-data; boundary=${long}`);
    expect(r.status).toBe(400);
    expect(r.body.detail).toBe(PARSE_ERROR);
  });
});

/** The payload scanner: only a real delimiter ends a part, and everything else is data. */
describe("the payload scanner", () => {
  test("boundary-looking text inside the payload stays in the payload", async () => {
    const r = await upload(filePart("a.png", "image/png", `${PNG}--${B}x`));
    expect(r.status).toBe(200);
    expect(r.body.url).toBe("data:image/png;base64,iVBORwAAAAAtLUJORHg=");
  });

  // Transport padding is legal in RFC 2046 and python_multipart does not accept it, so the
  // spaces and everything after them are read as more of the first part's data.
  test("transport padding after a delimiter becomes data", async () => {
    const raw =
      `--${B}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n` +
      `Content-Type: image/png\r\n\r\n${PNG}\r\n--${B}  \r\n` +
      `Content-Disposition: form-data; name="other"\r\n\r\nx\r\n--${B}--\r\n`;
    const r = await upload(raw);
    expect(r.status).toBe(200);
    // The spaces, the CRLF, the next part's headers and its body all land in the PNG.
    expect(decode(r.body.url)).toBe(
      PNG + `${CRLF}--${B}  ${CRLF}Content-Disposition: form-data; name="other"${CRLF}${CRLF}x`,
    );
  });

  test("a CR inside the payload does not end the part", async () => {
    const r = await upload(filePart("a.png", "image/png", `${PNG}\rtail`));
    expect(r.status).toBe(200);
    expect(decode(r.body.url)).toBe(`${PNG}\rtail`);
  });

  test("an empty form yields a missing field", async () => {
    const r = await upload(`--${B}--\r\n`);
    expect(r.status).toBe(422);
    expect(r.body.detail[0].type).toBe("missing");
  });
});
