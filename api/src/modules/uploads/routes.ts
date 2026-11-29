/**
 * Port of backend/app/api/v1/endpoints/uploads.py — one admin-only route that turns an image
 * into a `data:` URL.
 *
 * Nothing is stored. There is no S3 object, no file on disk, no row: the bytes come back
 * base64-encoded inside the response, and the admin UI writes that whole string into
 * `question_image_url` or an option's `image_url`. A 5 MB upload therefore becomes a ~6.7 MB
 * string in a Postgres column. That is the design, and it is reproduced rather than changed —
 * `storage_service.py` exists but this route does not use it.
 *
 * The body is read through `lib/multipart.ts` rather than `c.req.formData()`. Every gate below
 * turns on the Content-Type the client *declared* for the part, and Bun's FormData throws that
 * header away and substitutes a type guessed from the filename extension — which both refused
 * uploads the old backend accepted and accepted ones it refused. That file carries the detail.
 *
 * Python behaviours reproduced deliberately rather than "fixed":
 *   - The checks run in the order Python spells them: declared Content-Type, then SVG, then
 *     size, then magic bytes. So a 9 MB text file is rejected for being text, not for being
 *     big, and a 9 MB PNG is rejected for its size before anything looks at its header.
 *   - The Content-Type gate trusts the client; the mime that ends up in the data URL does not.
 *     PNG bytes sent as `text/plain` are refused with "File must be an image" even though the
 *     header is a valid PNG, and a GIF sent as `image/png` is accepted and labelled `image/gif`.
 *   - Both gates compare the header value raw, so they are as literal as Python's. `IMAGE/PNG`
 *     is not an image, and `image/svg+xml; charset=utf-8` is not an SVG — it is an image whose
 *     bytes then fail the magic-byte check.
 *   - "RIFF" alone is the WebP signature here — the `WEBP` bytes at offset 8 are never checked.
 *     A RIFF container that is really a .wav or an .avi, sent under any `image/*` type, is
 *     accepted and labelled `image/webp`. The Python calls this "close enough"; it is copied.
 *   - An empty file reaches the magic-byte check and fails it, so zero bytes answer
 *     "Unsupported or invalid image format" rather than anything about being empty.
 *   - A repeated `file` part is not an error: Starlette's form is a multi-dict and `form["file"]`
 *     hands back the last value, so the second upload silently wins.
 *   - The size bound is exclusive — exactly 5 MB passes, one byte more does not.
 *
 * The two 422s are built by hand. An upload is not a value Zod can describe, so there is no
 * schema for `formatZodError` to report on, and both bodies below are Pydantic's own output
 * for `Annotated[UploadFile, File()]` — including the empty `ctx.error` object, which is what
 * a non-serialisable `ValueError` collapses to on the wire.
 */
import { Hono } from "hono";
import type { UploadImageResult } from "@sat/contracts";
import { ApiError, badRequest } from "../../lib/errors";
import { lastEntry, parseFormData } from "../../lib/multipart";
import { contentEditor, type AuthEnv } from "../../middleware/auth";

export const uploadsRoutes = new Hono<AuthEnv>();

const MAX_SIZE = 5 * 1024 * 1024;

/**
 * In the order Python writes the dict, because `next(...)` takes the first signature that
 * matches and two of these could in principle both be prefixes of the same bytes.
 */
const MAGIC: readonly (readonly [Uint8Array, string])[] = [
  [new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png"], // \x89PNG
  [new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg"],
  [new Uint8Array([0x47, 0x49, 0x46, 0x38]), "image/gif"], // GIF8
  [new Uint8Array([0x52, 0x49, 0x46, 0x46]), "image/webp"], // RIFF
];

/** `{"detail": [{"type": "missing", …}]}` — no `file` part, or no multipart body at all. */
const missingFile = () =>
  new ApiError(422, [
    { type: "missing", loc: ["body", "file"], msg: "Field required", input: null },
  ]);

/** `file` arrived as a plain form value. Pydantic echoes the string and an empty ctx.error. */
const notAFile = (value: string) =>
  new ApiError(422, [
    {
      type: "value_error",
      loc: ["body", "file"],
      msg: "Value error, Expected UploadFile, received: <class 'str'>",
      input: value,
      ctx: { error: {} },
    },
  ]);

uploadsRoutes.post("/image", contentEditor, async (c) => {
  // A body that is not a form at all yields no entries rather than an error, which is how a
  // JSON payload here ends up reported as a missing field.
  const entries = parseFormData(
    c.req.header("content-type"),
    new Uint8Array(await c.req.arrayBuffer()),
  );

  // Last wins, exactly as `form["file"]` does on Starlette's multi-dict.
  const part = lastEntry(entries, "file");
  if (part === undefined) throw missingFile();
  if (part.kind === "field") throw notAFile(part.value);

  if (!part.type || !part.type.startsWith("image/"))
    throw badRequest("File must be an image");
  // SVG can carry embedded scripts, so it is refused on the declared type before the bytes
  // are looked at — the magic-byte table would never have matched it anyway.
  if (part.type === "image/svg+xml" || part.type === "image/svg")
    throw badRequest("SVG files are not allowed");

  const content = part.bytes;
  if (content.length > MAX_SIZE) throw badRequest("Image must be under 5 MB");

  const detected = MAGIC.find(([sig]) =>
    sig.every((byte, i) => content[i] === byte),
  )?.[1];
  if (detected === undefined)
    throw badRequest("Unsupported or invalid image format");

  // Standard, padded base64 with no line breaks — what base64.b64encode writes.
  const body: UploadImageResult = {
    url: `data:${detected};base64,${Buffer.from(content).toString("base64")}`,
  };
  return c.json(body);
});
