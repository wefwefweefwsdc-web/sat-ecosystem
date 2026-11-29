/**
 * Writes parsed sheet rows into `manual_sales` - as a diff, in one transaction, or not at all.
 *
 * A sheet is imported more than once: the sales team keeps adding to it. So the rows already in
 * the table are read first and every sheet row is sorted into one of four piles:
 *
 *   new        not in the table yet                       -> inserted
 *   same       in the table, every column equal           -> left alone
 *   changed    in the table, some column different        -> refused, unless asked to update
 *   forgotten  its person closed their account            -> left alone, always
 *
 * Rows in the table that the sheet no longer has are reported and never deleted: a row vanishing
 * from a spreadsheet is far more often a slip of somebody's hand than a refund.
 *
 * A dry run does all of that for real inside the transaction and then rolls it back, so what it
 * prints is what `--commit` would do, not a prediction of it. (A rollback does not return the ids
 * the id sequence handed out, so a dry run leaves a gap in `id`. Nothing reads meaning into one.)
 */
import type { Sql } from "postgres";
import { SALE_FIELDS, type SaleField, type SaleRow } from "./sheet";

/** The panel's source. Kept here, not imported from the service, so the CLI loads no db client. */
export const ADMIN_PANEL_SOURCE = "admin_panel";

export interface LoadOptions {
  /** Which sheet this is. Two sheets never share a row. */
  source: string;
  commit: boolean;
  /** Overwrite rows whose columns differ from the sheet. Off, a difference refuses the import. */
  updateChanged: boolean;
}

export interface LoadReport {
  committed: boolean;
  /** Set when the import was refused; nothing was written. */
  refused: string | null;
  inserted: number;
  same: number;
  /** Sheet ID and the columns that differ - never the values. */
  changed: Array<{ sheet_row: number; fields: SaleField[] }>;
  updated: number;
  /** Sheet IDs left alone because the person asked to be forgotten. */
  forgotten: number[];
  /** Sheet IDs in the table that this file does not have. */
  missing: number[];
  /** The table's rows for this source afterwards (or, in a dry run, as they would be). */
  totalRows: number;
  totalAmount: number;
}

/** The columns a sheet row is compared on, read back in the shape `SaleRow` has. */
const SELECT_EXISTING = `
  SELECT id, sheet_row, full_name, phone, phone_2, email, registered_on::text AS registered_on,
         region, district, school, plan_name, amount_uzs, payment_method, payment_status,
         starts_on::text AS starts_on, ends_on::text AS ends_on, recorded_by_name,
         promo_code, note, recorded_on::text AS recorded_on,
         personal_data_removed_at IS NOT NULL AS forgotten
    FROM manual_sales
   WHERE source = $1`;

type Existing = SaleRow & { id: number; forgotten: boolean };

class Rollback extends Error {
  constructor(readonly report: LoadReport) {
    super("dry run");
  }
}

export async function loadSales(sql: Sql, rows: readonly SaleRow[], options: LoadOptions): Promise<LoadReport> {
  const report: LoadReport = {
    committed: false,
    refused: null,
    inserted: 0,
    same: 0,
    changed: [],
    updated: 0,
    forgotten: [],
    missing: [],
    totalRows: 0,
    totalAmount: 0,
  };

  // Sales entered in the admin panel live under this source. An import under it would diff the
  // panel's rows against a spreadsheet that has never heard of them - and a spreadsheet cannot
  // grant the access those sales did. Refused here, not only in the CLI, so no caller can.
  if (options.source === ADMIN_PANEL_SOURCE) {
    report.refused = `"${ADMIN_PANEL_SOURCE}" is reserved for sales recorded in the admin panel`;
    return report;
  }

  try {
    await sql.begin(async (tx) => {
      // Two imports at once would each read the table, each decide a row is new, and one would
      // die on the unique constraint halfway through. SHARE ROW EXCLUSIVE conflicts with itself,
      // so the second waits for the first - for five seconds, then gives up rather than hang.
      await tx.unsafe("SET LOCAL lock_timeout = '5s'");
      await tx.unsafe("LOCK TABLE manual_sales IN SHARE ROW EXCLUSIVE MODE");

      const existing = new Map<number, Existing>();
      for (const row of await tx.unsafe<Existing[]>(SELECT_EXISTING, [options.source])) {
        existing.set(row.sheet_row, row);
      }
      const before = existing.size;

      const fresh: SaleRow[] = [];
      const updates: Array<{ id: number; row: SaleRow }> = [];
      for (const row of rows) {
        const current = existing.get(row.sheet_row);
        if (!current) {
          fresh.push(row);
        } else if (current.forgotten) {
          report.forgotten.push(row.sheet_row);
        } else {
          const fields = SALE_FIELDS.filter((f) => current[f] !== row[f]);
          if (fields.length === 0) report.same++;
          else {
            report.changed.push({ sheet_row: row.sheet_row, fields });
            updates.push({ id: current.id, row });
          }
        }
      }
      const inFile = new Set(rows.map((r) => r.sheet_row));
      report.missing = [...existing.keys()].filter((id) => !inFile.has(id)).sort((a, b) => a - b);

      if (report.changed.length > 0 && !options.updateChanged) {
        report.refused =
          `${report.changed.length} row(s) already imported now read differently in the sheet. ` +
          "Nothing was written. Check them, then run again with --update-changed to overwrite them.";
        throw new Rollback(report);
      }

      // One multi-row INSERT per 500 rows: well under Postgres's 65535-parameter ceiling at 20 columns a row.
      for (let i = 0; i < fresh.length; i += 500) {
        const batch = fresh.slice(i, i + 500).map((row) => ({ source: options.source, ...row }));
        const written = await tx`INSERT INTO manual_sales ${tx(batch, "source", ...SALE_FIELDS)} RETURNING id`;
        report.inserted += written.length;
      }
      for (const { id, row } of updates) {
        const fields = SALE_FIELDS.filter((f) => f !== "sheet_row");
        await tx`UPDATE manual_sales SET ${tx(row, ...fields)}, updated_at = NOW() WHERE id = ${id}`;
        report.updated++;
      }

      const [totals] = await tx.unsafe<Array<{ n: number; amount: string | null }>>(
        "SELECT count(*)::int AS n, sum(amount_uzs)::text AS amount FROM manual_sales WHERE source = $1",
        [options.source],
      );
      report.totalRows = totals?.n ?? 0;
      report.totalAmount = Number(totals?.amount ?? 0);
      if (report.totalRows !== before + report.inserted) {
        throw new Error(`Expected ${before + report.inserted} rows for this source after the import, found ${report.totalRows}. Rolled back.`);
      }

      if (!options.commit) throw new Rollback(report);
    });
    report.committed = true;
    return report;
  } catch (err) {
    if (err instanceof Rollback) return err.report;
    throw err;
  }
}
