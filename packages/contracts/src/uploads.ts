/**
 * Port of backend/app/api/v1/endpoints/uploads.py.
 *
 * There is nothing to port from Pydantic: that file declares no schemas, no enums and no
 * `response_model`. Its one route takes a multipart `file` part and returns a bare dict
 * literal, so the whole contract is that dict's single key.
 *
 * There is no Zod request schema either. An `UploadFile` is not a value Zod can describe, and
 * the two 422s FastAPI raises for the field — a part that is missing, and one that arrived as
 * a plain form value instead of a file — are Pydantic errors that `formatZodError` would never
 * produce. The route builds those two bodies by hand, which is also where the multipart body
 * is parsed, so nothing about the request shape is expressible here.
 */

/** The 200 body of `POST /uploads/image`. */
export interface UploadImageResult {
  /**
   * `data:<mime>;base64,<standard padded base64 of the bytes>`, where the mime is the one the
   * server sniffed from the magic bytes — `image/png`, `image/jpeg`, `image/gif` or
   * `image/webp` — never the Content-Type the client declared.
   *
   * Nothing is stored anywhere: no S3 object, no file on disk, no row. The route hands the
   * data URL back and the admin UI writes the whole string into `question_image_url` or an
   * option's `image_url` through the questions endpoints, so a 5 MB upload becomes a ~6.7 MB
   * string in a database column.
   */
  url: string;
}
