/**
 * Port of the Pydantic models declared inline in
 * backend/app/api/v1/endpoints/qr_codes.py — the admin-only editable-QR CRUD.
 *
 * A QR code row is a slug plus a destination the admin can repoint later, which is the whole
 * point: the printed code carries `/r/<slug>`, never the destination itself. The scanning half
 * (`GET /r/{slug}`) lives on the app root in main.py, not in this router, and is already
 * ported in api/src/static.ts.
 *
 * `QRCodeResponse` deliberately omits `created_at` / `updated_at` even though the table carries
 * both, so this module puts no datetime on the wire at all — the `Z` vs `+00:00` question never
 * arises here. Do not "complete" the response with the timestamps: it would change both the
 * contract and the key order.
 */
import { z } from "zod";

/**
 * `QRCodeCreate` — two bare required strings. There is no `Field` constraint anywhere and, in
 * particular, no URL validation: "not a url", "javascript:alert(1)" and "" are all stored with a
 * 201. The only scheme check in the whole feature happens at scan time, in `/r/{slug}`. Adding
 * `.url()` here would reject payloads the Python accepts.
 *
 * Pydantic v2's lax mode does not coerce int/float/bool into `str`, so `{"title": 123}` is a 422
 * — hence plain `z.string()` with no `z.coerce`.
 */
export const QRCodeCreate = z.object({
  title: z.string(),
  destination_url: z.string(),
});
export type QRCodeCreate = z.infer<typeof QRCodeCreate>;

/**
 * `QRCodeUpdate` — both fields default to `None`, and the route guards with `is not None`, so an
 * explicit JSON `null` is indistinguishable from an omitted key: neither clears the field. The
 * `.nullable().optional()` pair records exactly that.
 */
export const QRCodeUpdate = z.object({
  title: z.string().nullable().optional(),
  destination_url: z.string().nullable().optional(),
});
export type QRCodeUpdate = z.infer<typeof QRCodeUpdate>;

/** The one response model of the module; keys in Pydantic's declaration order. */
export interface QRCodeResponse {
  id: number;
  slug: string;
  title: string;
  destination_url: string;
  scan_count: number;
}
