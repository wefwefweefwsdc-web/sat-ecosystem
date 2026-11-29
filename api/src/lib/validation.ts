/**
 * Zod → FastAPI/Pydantic-shaped 422 bodies:
 *   {"detail": [{"type": "...", "loc": ["body", "field"], "msg": "...", "input": ..., "ctx": {...}}]}
 *
 * Clients (web + mobile) only read `detail` as a string or join `detail[].msg`, but the parity
 * harness compares whole bodies against the FastAPI original, so every field Pydantic emits
 * (`type`, `loc`, `msg`, `input`, `ctx`) is reproduced here.
 *
 * JSON bodies are read by hand instead of through hono/validator, because that helper answers
 * malformed JSON with its own 400 before any hook runs; FastAPI answers 422 `json_invalid`.
 */
import { zValidator } from "@hono/zod-validator";
import type { Context, Env, MiddlewareHandler, ValidationTargets } from "hono";
import { createMiddleware } from "hono/factory";
import type { z, ZodError, ZodType } from "zod";
import { INT_MESSAGES, parsePydanticInt } from "@sat/contracts";
import { ApiError } from "./errors";

type Target = keyof ValidationTargets;
type Issue = ZodError["issues"][number];

export interface PydanticIssue {
  type: string;
  loc: (string | number)[];
  msg: string;
  input: unknown;
  ctx?: Record<string, unknown>;
}

/** FastAPI names the request part, not the parser: JSON and form bodies are both "body". */
const LOC_PREFIX: Record<Target, string> = {
  json: "body",
  form: "body",
  query: "query",
  param: "path",
  header: "header",
  cookie: "cookie",
};

/**
 * email-validator's messages, in the order it checks them. Only the reasons a client can
 * realistically trigger are reproduced; anything else falls back to the generic sentence.
 */
export function emailReason(input: unknown): string {
  const value = typeof input === "string" ? input : "";
  const at = value.lastIndexOf("@");
  if (at < 0) return "An email address must have an @-sign.";
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (!local) return "There must be something before the @-sign.";
  if (!domain) return "There must be something after the @-sign.";
  if (!domain.includes("."))
    return "The part after the @-sign is not valid. It should have a period.";
  return "The email address is not valid.";
}

/** Pydantic's enum ctx: "'a', 'b' or 'c'". */
function expectedEnum(values: readonly unknown[]): string {
  const quoted = values.map((v) =>
    typeof v === "string" ? `'${v}'` : String(v),
  );
  if (quoted.length <= 1) return quoted.join("");
  return `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}`;
}

/**
 * Translate one Zod issue. `value` is the offending value taken from the *original* input,
 * not Zod's (possibly coerced) `issue.input`, because Pydantic reports what the client sent.
 */
function pydanticIssue(
  issue: Issue,
  value: unknown,
): Pick<PydanticIssue, "type" | "msg" | "ctx"> & { inputOverride?: unknown } {
  const anyIssue = issue as Issue & {
    expected?: string;
    minimum?: number;
    maximum?: number;
    origin?: string;
    format?: string;
    values?: readonly unknown[];
    params?: {
      pydantic?: string;
      ctx?: Record<string, unknown>;
      input?: unknown;
    };
  };
  switch (issue.code) {
    case "invalid_type": {
      if (value === undefined)
        return { type: "missing", msg: "Field required" };
      const expected = anyIssue.expected ?? "value";
      if (expected === "object") {
        return {
          type: "model_attributes_type",
          msg: "Input should be a valid dictionary or object to extract fields from",
        };
      }
      if (expected === "number" || expected === "int") {
        if (typeof value === "string") {
          return {
            type: "int_parsing",
            msg: "Input should be a valid integer, unable to parse string as an integer",
          };
        }
        if (typeof value === "number" && Number.isFinite(value)) {
          return {
            type: "int_from_float",
            msg: "Input should be a valid integer, got a number with a fractional part",
          };
        }
        return { type: "int_type", msg: "Input should be a valid integer" };
      }
      // Zod names the container, Pydantic names the Python type behind it: a `z.record`
      // stands for a `dict` annotation and a `z.array` for a `list`, and neither "record"
      // nor "array" is a word Pydantic would ever print.
      if (expected === "record")
        return { type: "dict_type", msg: "Input should be a valid dictionary" };
      if (expected === "array")
        return { type: "list_type", msg: "Input should be a valid list" };
      if (expected === "boolean") {
        // Pydantic's name for the type is `bool`, not `boolean`, and a string it simply could
        // not read is a parsing failure rather than a type failure.
        if (typeof value === "string") {
          return {
            type: "bool_parsing",
            msg: "Input should be a valid boolean, unable to interpret input",
          };
        }
        return { type: "bool_type", msg: "Input should be a valid boolean" };
      }
      return {
        type: `${expected}_type`,
        msg: `Input should be a valid ${expected}`,
      };
    }
    case "too_small": {
      const min = anyIssue.minimum ?? 0;
      if (anyIssue.origin === "string") {
        return {
          type: "string_too_short",
          msg: `String should have at least ${min} character${min === 1 ? "" : "s"}`,
          ctx: { min_length: min },
        };
      }
      return {
        type: "greater_than_equal",
        msg: `Input should be greater than or equal to ${min}`,
        ctx: { ge: min },
      };
    }
    case "too_big": {
      const max = anyIssue.maximum ?? 0;
      if (anyIssue.origin === "string") {
        return {
          type: "string_too_long",
          msg: `String should have at most ${max} character${max === 1 ? "" : "s"}`,
          ctx: { max_length: max },
        };
      }
      return {
        type: "less_than_equal",
        msg: `Input should be less than or equal to ${max}`,
        ctx: { le: max },
      };
    }
    case "invalid_format":
      if (anyIssue.format === "email") {
        const reason = emailReason(value);
        return {
          type: "value_error",
          msg: `value is not a valid email address: ${reason}`,
          ctx: { reason },
        };
      }
      return {
        type: "value_error",
        msg: `Value error, ${issue.message}`,
        ctx: { error: {} },
      };
    case "invalid_value": {
      // Zod checks membership before presence, so an absent required enum arrives here too;
      // Pydantic calls that a missing field, not a bad value.
      if (value === undefined)
        return { type: "missing", msg: "Field required" };
      const expected = expectedEnum(anyIssue.values ?? []);
      return {
        type: "enum",
        msg: `Input should be ${expected}`,
        ctx: { expected },
      };
    }
    case "custom":
      // A schema can name the exact Pydantic error it stands in for:
      //   ctx.addIssue({ code: "custom", message, params: { pydantic: "bool_parsing" } })
      // `params.input` overrides the reported input, for the few Pydantic errors whose `loc`
      // does not address a value inside the body — a bad dict *key*, say.
      if (anyIssue.params?.pydantic) {
        return {
          type: anyIssue.params.pydantic,
          msg: issue.message,
          ctx: anyIssue.params.ctx,
          inputOverride: anyIssue.params.input,
        };
      }
      return {
        type: "value_error",
        msg: `Value error, ${issue.message}`,
        ctx: { error: {} },
      };
    default:
      return { type: issue.code, msg: issue.message };
  }
}

function valueAt(input: unknown, path: (string | number)[]): unknown {
  let value: unknown = input;
  for (const key of path) {
    value =
      value && typeof value === "object"
        ? (value as Record<string | number, unknown>)[key]
        : undefined;
  }
  return value;
}

export function formatZodError(
  target: Target,
  error: { issues: readonly Issue[] },
  input: unknown,
): PydanticIssue[] {
  return error.issues.map((issue) => {
    const path = issue.path.map((p) => (typeof p === "symbol" ? String(p) : p));
    const value = valueAt(input, path);
    const { type, msg, ctx, inputOverride } = pydanticIssue(issue, value);
    // Pydantic reports the *parent* object as the input of a missing field.
    const reported =
      inputOverride !== undefined
        ? inputOverride
        : type === "missing"
          ? valueAt(input, path.slice(0, -1))
          : value;
    const out: PydanticIssue = {
      type,
      loc: [LOC_PREFIX[target], ...path],
      msg,
      input: reported,
    };
    if (ctx) out.ctx = ctx;
    return out;
  });
}

export function parseOrThrow<T extends ZodType>(
  target: Target,
  schema: T,
  input: unknown,
): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new ApiError(422, formatZodError(target, result.error, input));
  return result.data as z.output<T>;
}

// ---------------------------------------------------------------------------------------------
// JSON bodies, FastAPI style
// ---------------------------------------------------------------------------------------------

const JSON_MEDIA_TYPE = /^application\/(?:[\w.+-]+\+)?json\b/i;

function jsonDecodeError(err: unknown): PydanticIssue {
  const message = err instanceof Error ? err.message : String(err);
  // FastAPI puts the decoder's char offset in loc[1] and its message in ctx.error; the
  // parity harness masks both since no two JSON parsers agree on the wording.
  return {
    type: "json_invalid",
    loc: ["body", 0],
    msg: "JSON decode error",
    input: {},
    ctx: { error: message },
  };
}

/**
 * Read the request body the way FastAPI does for `body: Model` parameters: a non-JSON
 * content type or an empty body counts as "no body" (`undefined`); malformed JSON is a 422.
 */
export async function readJsonBody(c: Context): Promise<unknown> {
  const contentType = (c.req.header("content-type") ?? "").trim();
  if (!JSON_MEDIA_TYPE.test(contentType)) return undefined;
  const text = await c.req.text();
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ApiError(422, [jsonDecodeError(err)]);
  }
}

/**
 * `body: Model | None = None` — no body → null; a body → validated or 422.
 *
 * A body of literal `null` counts as no body. FastAPI decodes the JSON first and then tests
 * the decoded value for `None` before it ever reaches the model, so `null` takes the field's
 * default rather than failing validation against it.
 */
export async function optionalJsonBody<T extends ZodType>(
  c: Context,
  schema: T,
): Promise<z.output<T> | null> {
  const body = await readJsonBody(c);
  if (body === undefined || body === null) return null;
  return parseOrThrow("json", schema, body);
}

type Validated<T extends ZodType, K extends Target> = MiddlewareHandler<
  Env,
  string,
  { in: { [P in K]: z.input<T> }; out: { [P in K]: z.output<T> } }
>;

function jsonValidator<T extends ZodType>(schema: T) {
  return createMiddleware(async (c, next) => {
    const body = await readJsonBody(c);
    // `null` is the same as nothing here too, and for a required model that is a missing
    // field reported against the body itself rather than a type error inside it.
    if (body === undefined || body === null) {
      throw new ApiError(422, [
        { type: "missing", loc: ["body"], msg: "Field required", input: null },
      ]);
    }
    c.req.addValidatedData(
      "json",
      parseOrThrow("json", schema, body) as object,
    );
    await next();
  });
}

/** Route-level validation with the FastAPI 422 envelope; `c.req.valid(target)` is typed. */
export function validate<T extends ZodType, K extends Target>(
  target: K,
  schema: T,
): Validated<T, K> {
  if (target === "json")
    return jsonValidator(schema) as unknown as Validated<T, K>;
  const middleware = zValidator(target, schema, (result, c) => {
    if (!result.success) {
      return c.json(
        {
          detail: formatZodError(
            target,
            result.error,
            result.data ?? undefined,
          ),
        },
        422,
      );
    }
  });
  return middleware as unknown as Validated<T, K>;
}

/** FastAPI `user_id: int` path params: non-integers are a 422 with Pydantic's int_parsing issue. */
export function pathInt(
  c: { req: { param: (name: string) => string | undefined } },
  name: string,
): number {
  const raw = c.req.param(name) ?? "";
  if (!/^-?\d+$/.test(raw)) {
    throw new ApiError(422, [
      {
        type: "int_parsing",
        loc: ["path", name],
        msg: "Input should be a valid integer, unable to parse string as an integer",
        input: raw,
      },
    ]);
  }
  return Number(raw);
}

/**
 * Several `int` path params at once. FastAPI validates *every* declared parameter before it
 * answers, so `/books/abc/chapters/xyz` comes back with two issues in one 422 — in the order
 * the handler declares them — rather than only the first one that failed.
 */
export function pathInts<const N extends readonly string[]>(
  c: { req: { param: (name: string) => string | undefined } },
  ...names: N
): { [K in keyof N]: number } {
  const issues: PydanticIssue[] = [];
  const out: number[] = [];
  for (const name of names) {
    const raw = c.req.param(name) ?? "";
    if (/^-?\d+$/.test(raw)) {
      out.push(Number(raw));
    } else {
      out.push(NaN);
      issues.push({
        type: "int_parsing",
        loc: ["path", name],
        msg: "Input should be a valid integer, unable to parse string as an integer",
        input: raw,
      });
    }
  }
  if (issues.length) throw new ApiError(422, issues);
  return out as { [K in keyof N]: number };
}

/**
 * Path *and* query `int` parameters together, for a handler that declares both. FastAPI builds
 * one issue list out of every declared parameter before it answers, so
 * `/classes/abc/students?student_id=abc` comes back with two issues in a single 422 — the path
 * one first, because that is the order the handler declares them in — rather than only the path
 * one. The query names are the required kind (`student_id: int`, no default), so an absent one
 * is `missing` with a **null** input — not the query dict Pydantic names for a missing body
 * field.
 */
export function paramInts<
  const P extends readonly string[],
  const Q extends readonly string[],
>(
  c: {
    req: {
      param: (name: string) => string | undefined;
      query: (name: string) => string | undefined;
    };
  },
  paths: P,
  queries: Q,
): Record<P[number] | Q[number], number> {
  const issues: PydanticIssue[] = [];
  const out: Record<string, number> = {};

  for (const name of paths) {
    const raw = c.req.param(name) ?? "";
    if (/^-?\d+$/.test(raw)) {
      out[name] = Number(raw);
    } else {
      out[name] = NaN;
      issues.push({
        type: "int_parsing",
        loc: ["path", name],
        msg: "Input should be a valid integer, unable to parse string as an integer",
        input: raw,
      });
    }
  }

  for (const name of queries) {
    const raw = c.req.query(name);
    if (raw === undefined) {
      out[name] = NaN;
      issues.push({ type: "missing", loc: ["query", name], msg: "Field required", input: null });
      continue;
    }
    const parsed = parsePydanticInt(raw);
    if ("error" in parsed) {
      out[name] = NaN;
      issues.push({
        type: parsed.error,
        loc: ["query", name],
        msg: INT_MESSAGES[parsed.error],
        input: raw,
      });
    } else {
      out[name] = parsed.value;
    }
  }

  if (issues.length) throw new ApiError(422, issues);
  return out as Record<P[number] | Q[number], number>;
}

/**
 * Path `int` params and a JSON body checked in one pass, which is the order FastAPI works in:
 * the body bytes are decoded first (a malformed document is a lone `json_invalid` and nothing
 * else), then `solve_dependencies` collects the path errors and the body errors into a single
 * 422 — path first, because that is the order the handler declares them in. Validating the two
 * separately would answer `PATCH /teacher/groups/abc` + a bad body with only half the issues.
 */
export async function pathIntsAndJson<
  const P extends readonly string[],
  T extends ZodType,
>(
  c: Context,
  paths: P,
  schema: T,
): Promise<[{ [K in keyof P]: number }, z.output<T>]> {
  const body = await readJsonBody(c);
  const issues: PydanticIssue[] = [];
  const ids: number[] = [];

  for (const name of paths) {
    const raw = c.req.param(name) ?? "";
    if (/^-?\d+$/.test(raw)) {
      ids.push(Number(raw));
    } else {
      ids.push(NaN);
      issues.push({
        type: "int_parsing",
        loc: ["path", name],
        msg: "Input should be a valid integer, unable to parse string as an integer",
        input: raw,
      });
    }
  }

  let data: unknown;
  if (body === undefined) {
    issues.push({ type: "missing", loc: ["body"], msg: "Field required", input: null });
  } else {
    const result = schema.safeParse(body);
    if (result.success) data = result.data;
    else issues.push(...formatZodError("json", result.error, body));
  }

  if (issues.length) throw new ApiError(422, issues);
  return [ids as { [K in keyof P]: number }, data as z.output<T>];
}
