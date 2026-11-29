/**
 * bun run import:manual-sales -- --csv <file> [--commit] [options]
 *
 * Loads the "Manual selling" sheet's CSV export into `manual_sales`. Without --commit it is a
 * dry run: everything happens inside a transaction that is then rolled back.
 *
 *   --csv <file>             the sheet, downloaded as File > Download > CSV (required)
 *   --source <name>          which sheet this is (default: manual_selling)
 *   --commit                 keep what the run wrote
 *   --update-changed         overwrite rows that already exist but now read differently
 *   --ignore-column <title>  leave out a filled column the import does not know (repeatable)
 *   --slash-dates dmy|mdy    how to read a date like 3/4/2025
 *   --allow-remote <host>    permit a database that is not on this machine, named exactly
 *
 * The database is whatever the API would use: DATABASE_URL if set, else POSTGRES_* from api/.env.
 *
 * Nothing this prints comes from a cell. The sheet holds pupils' names, phones and addresses,
 * and a terminal is a place they get copied from - so every message is a row, a column, a count.
 */
import { databaseUrl } from "../../config";
import { sql } from "../../db/client";
import { loadSales } from "./load";
import { parseSheet, type ParseOptions } from "./sheet";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"];

interface Args {
  csv: string | null;
  source: string;
  commit: boolean;
  updateChanged: boolean;
  ignoreColumns: string[];
  slashDates: ParseOptions["slashDates"];
  allowRemote: string | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    csv: null,
    source: "manual_selling",
    commit: false,
    updateChanged: false,
    ignoreColumns: [],
    slashDates: undefined,
    allowRemote: null,
  };
  for (let i = 0; i < argv.length; i++) {
    let flag = argv[i]!;
    let value: string | undefined;
    const eq = flag.indexOf("=");
    if (flag.startsWith("--") && eq > 0) {
      value = flag.slice(eq + 1);
      flag = flag.slice(0, eq);
    }
    const next = (): string => {
      const v = value ?? argv[++i];
      if (v === undefined || v === "") throw new Error(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case "--csv":
        args.csv = next();
        break;
      case "--source":
        args.source = next();
        break;
      // A switch, not a setting: --commit=false must not read as --commit.
      case "--commit":
        if (value !== undefined) throw new Error(`${flag} takes no value`);
        args.commit = true;
        break;
      case "--update-changed":
        if (value !== undefined) throw new Error(`${flag} takes no value`);
        args.updateChanged = true;
        break;
      case "--ignore-column":
        args.ignoreColumns.push(next());
        break;
      case "--slash-dates": {
        const v = next();
        if (v !== "dmy" && v !== "mdy") throw new Error("--slash-dates takes dmy or mdy");
        args.slashDates = v;
        break;
      }
      case "--allow-remote":
        args.allowRemote = next();
        break;
      default:
        throw new Error(`Unknown option ${flag}`);
    }
  }
  if (!args.csv) throw new Error("--csv <file> is required");
  if (args.source.length > 100) throw new Error("--source is longer than the 100 characters the table holds");
  return args;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  // Where this is about to write, said before anything is read - host, port and database only.
  const target = new URL(databaseUrl);
  const host = target.hostname;
  const where = `${host}:${target.port || "5432"}${target.pathname}`;
  console.log(`Database: ${where}`);
  console.log(`Mode:     ${args.commit ? "COMMIT - rows will be written" : "dry run - nothing will be kept"}`);
  if (!LOCAL_HOSTS.includes(host) && args.allowRemote !== host) {
    console.error(`\nRefusing: ${host} is not this machine. Pass --allow-remote ${host} if that is really where this belongs.`);
    return 2;
  }

  const file = Bun.file(args.csv!);
  if (!(await file.exists())) {
    console.error(`\nNo file at ${args.csv}`);
    return 2;
  }
  const parsed = parseSheet(await file.text(), { ignoreColumns: args.ignoreColumns, slashDates: args.slashDates });

  console.log("\nColumns:");
  for (const { header, field } of parsed.mapping) console.log(`  ${header}  ->  ${field}`);
  for (const { header, why } of parsed.skippedColumns) console.log(`  ${header}  ->  (skipped: ${why})`);

  if (parsed.errors.length > 0) {
    console.error(`\n${parsed.errors.length} problem(s) - nothing was written:`);
    for (const e of parsed.errors.slice(0, 200)) {
      console.error(`  row ${e.row}${e.id === null ? "" : ` (ID ${e.id})`}, ${e.column}: ${e.reason}`);
    }
    if (parsed.errors.length > 200) console.error(`  ... and ${parsed.errors.length - 200} more`);
    return 1;
  }

  console.log(`\nSheet: ${parsed.rows.length} sale(s)${parsed.blankRows ? `, ${parsed.blankRows} empty row(s) skipped` : ""}`);
  if (parsed.numberedRows) console.log(`       ${parsed.numberedRows} row(s) with an ID and nothing else skipped - numbered ahead, not yet sales`);
  const blanks = Object.entries(parsed.blanks);
  if (blanks.length > 0) {
    console.log("Empty cells, stored as NULL:");
    for (const [field, n] of blanks) console.log(`  ${field}: ${n}`);
  }
  for (const w of parsed.warnings) console.log(`Note: ${w}`);

  const report = await loadSales(sql, parsed.rows, {
    source: args.source,
    commit: args.commit,
    updateChanged: args.updateChanged,
  });

  if (report.changed.length > 0) {
    console.log(`\nAlready imported, now different (${report.changed.length}):`);
    for (const c of report.changed.slice(0, 200)) console.log(`  ID ${c.sheet_row}: ${c.fields.join(", ")}`);
  }
  if (report.refused) {
    console.error(`\nRefused: ${report.refused}`);
    return 1;
  }
  const verb = report.committed ? "" : "would be ";
  console.log(`\n${verb}inserted: ${report.inserted}`);
  console.log(`unchanged:  ${report.same}`);
  if (report.updated) console.log(`${verb}updated:  ${report.updated}`);
  if (report.forgotten.length) {
    console.log(`left alone, person asked to be forgotten: ${report.forgotten.length} (IDs ${report.forgotten.join(", ")})`);
  }
  if (report.missing.length) {
    console.log(`in the table but not in this file (kept): ${report.missing.length} (IDs ${report.missing.join(", ")})`);
  }
  console.log(`\n"${args.source}" ${report.committed ? "now holds" : "would hold"} ${report.totalRows} row(s), ${report.totalAmount.toLocaleString("en-US")} so'm in total.`);
  console.log(report.committed ? "Committed." : "Dry run - rolled back. Add --commit to keep it.");
  return 0;
}

if (import.meta.main) {
  let code = 1;
  try {
    code = await main();
  } catch (err) {
    // A driver error can quote the statement's parameters; print only its first line.
    console.error(`\nFailed: ${((err as Error).message ?? String(err)).split("\n")[0]}`);
  } finally {
    await sql.end({ timeout: 5 });
  }
  process.exit(code);
}
