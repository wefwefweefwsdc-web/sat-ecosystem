/**
 * Query-string coercions that have to behave exactly like Pydantic's, because FastAPI's
 * behaviour is the contract.
 */
import { z } from "zod";

const TRUTHY = new Set(["true", "1", "yes", "on", "t", "y"]);
const FALSY = new Set(["false", "0", "no", "off", "f", "n"]);

/**
 * `bool` in a FastAPI query reads this exact set, case-insensitively — "T" and "Y" included,
 * and nothing else: " true" (leading space), "2" and "" all come back as a 422 whose type is
 * `bool_parsing`. Absent stays absent, which is what `bool | None = None` means in Python.
 */
export const queryBool = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || typeof value === "boolean") return value;
    const key = value.toLowerCase();
    if (TRUTHY.has(key)) return true;
    if (FALSY.has(key)) return false;
    ctx.addIssue({
      code: "custom",
      message: "Input should be a valid boolean, unable to interpret input",
      params: { pydantic: "bool_parsing" },
    });
    return z.NEVER;
  });

/**
 * `Query(default, pattern="^(a|b)$")`. Pydantic checks the pattern with `re.search`, but
 * every pattern in this API is anchored, so a plain `RegExp.test` is the same thing. The
 * default is never validated (FastAPI only validates what the client sent), and a miss is a
 * 422 whose type is `string_pattern_mismatch` — not the generic `value_error` Zod's own
 * regex check would produce.
 */
export function queryPattern<T extends string>(pattern: string, fallback: T) {
  const re = new RegExp(pattern);
  return z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return fallback;
      if (!re.test(value)) {
        ctx.addIssue({
          code: "custom",
          message: `String should match pattern '${pattern}'`,
          params: { pydantic: "string_pattern_mismatch", ctx: { pattern } },
        });
        return z.NEVER;
      }
      return value as T;
    });
}

// ---------------------------------------------------------------------------------------------
// `int` query parameters
// ---------------------------------------------------------------------------------------------

/**
 * pydantic-core's `str_as_int`, which is what a FastAPI `int` query parameter runs: trim, try
 * to read the whole thing as an integer, and failing that read it as a float and demand the
 * fraction be empty. So `" 5 "` and `"5.0"` are both 5, `"5.5"` is an `int_from_float`, and
 * anything else — `""` included — is an `int_parsing`.
 *
 * `z.coerce.number()` cannot stand in for this: `Number("")` is 0, so an empty parameter would
 * sail through as a zero where FastAPI answers 422.
 */
export type ParsedInt = { value: number } | { error: "int_parsing" | "int_from_float" };

const INT_RE = /^[+-]?\d+$/;
const FLOAT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export const INT_MESSAGES = {
  int_parsing: "Input should be a valid integer, unable to parse string as an integer",
  int_from_float: "Input should be a valid integer, got a number with a fractional part",
} as const;

export function parsePydanticInt(raw: string): ParsedInt {
  const s = raw.trim();
  if (INT_RE.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) ? { value: n } : { error: "int_parsing" };
  }
  if (FLOAT_RE.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return { error: "int_parsing" };
    return Number.isInteger(n) ? { value: n } : { error: "int_from_float" };
  }
  return { error: "int_parsing" };
}

/**
 * The constraint half of `Query(default, ge=…, le=…)`. The bound check lives *inside*
 * pydantic-core's int validator, next to the parse, so a bound failure reports the raw string the
 * client sent — not the integer it just parsed out of it. `?page=0` answers `"input": "0"`.
 */
function checkInt(raw: string, opts: { ge?: number; le?: number }, ctx: z.RefinementCtx): number {
  const parsed = parsePydanticInt(raw);
  if ("error" in parsed) {
    ctx.addIssue({
      code: "custom",
      message: INT_MESSAGES[parsed.error],
      params: { pydantic: parsed.error },
    });
    return z.NEVER;
  }
  if (opts.ge !== undefined && parsed.value < opts.ge) {
    ctx.addIssue({
      code: "custom",
      message: `Input should be greater than or equal to ${opts.ge}`,
      params: { pydantic: "greater_than_equal", ctx: { ge: opts.ge }, input: raw },
    });
    return z.NEVER;
  }
  if (opts.le !== undefined && parsed.value > opts.le) {
    ctx.addIssue({
      code: "custom",
      message: `Input should be less than or equal to ${opts.le}`,
      params: { pydantic: "less_than_equal", ctx: { le: opts.le }, input: raw },
    });
    return z.NEVER;
  }
  return parsed.value;
}

/** `x: int | None = None` — absent stays absent, present is parsed the way Pydantic parses it. */
export function queryInt(opts: { ge?: number; le?: number } = {}) {
  return z
    .string()
    .optional()
    .transform((value, ctx) => (value === undefined ? undefined : checkInt(value, opts, ctx)));
}

/** `x: int = Query(default, ge=…, le=…)`. FastAPI never validates a default, so neither do we. */
export function queryIntDefault(fallback: number, opts: { ge?: number; le?: number } = {}) {
  return z
    .string()
    .optional()
    .transform((value, ctx) => (value === undefined ? fallback : checkInt(value, opts, ctx)));
}

// ---------------------------------------------------------------------------------------------
// `int` fields in a JSON body
// ---------------------------------------------------------------------------------------------

/**
 * The same `int` annotation in a *body* is a different validator from the query one above. The
 * JSON has already been decoded by the time pydantic-core sees it, so it is coercing a Python
 * value in lax mode rather than reading a string, and the rules it follows are Python's own:
 * `true` is 1, `2.0` is 2, and `"5"`, `" 5 "`, `"+5"`, `"007"`, `"1_000"` and `"5.00"` are all
 * read as integers.
 *
 * What it refuses is worth writing down, because it is not symmetric. A *string* that is not a
 * whole number is an `int_parsing` failure — `"5.5"`, `"1e3"`, `"5."` and `".5"` are all
 * refused, exactly as Python's own `int()` refuses them — while the *number* 2.5 is an
 * `int_from_float`. Verified against the running FastAPI server rather than assumed.
 *
 * Only the coercion lives here. Anything this leaves alone falls through to the plain
 * `z.number().int()` behind it, and lib/validation.ts already turns each of that schema's
 * failures into the issue Pydantic would have raised for the same value.
 */
const PY_INT = /^[+-]?\d+(?:_\d+)*$/;
const PY_WHOLE_FLOAT = /^[+-]?\d+(?:_\d+)*\.0+$/;

export function laxInt(value: unknown): unknown {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (PY_INT.test(trimmed) || PY_WHOLE_FLOAT.test(trimmed))
    return Number(trimmed.replace(/_/g, ""));
  return value;
}

/** `x: int` in a request body, with Pydantic's lax coercion in front of it. */
export const bodyInt = () => z.preprocess(laxInt, z.number().int());
