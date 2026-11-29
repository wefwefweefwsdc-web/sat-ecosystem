import { z } from "zod";
import { queryBool } from "@sat/contracts";

/**
 * `include_inactive` on the admin's class list. A bare `bool | None = None` in FastAPI terms:
 * absent means "live classes only", and anything Pydantic would not read as a boolean is a
 * 422 rather than a silent false.
 */
export const IncludeInactiveQuery = z.object({ include_inactive: queryBool });
export type IncludeInactiveQuery = z.infer<typeof IncludeInactiveQuery>;
