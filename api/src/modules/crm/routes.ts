import { grantPlatformTrial, studentSubjects, paidAccounts } from "./service";
/**
 * /api/v1/crm - the CRM behind the /kassa pages. Every route lets in the four CRM roles or fewer,
 * except /me, a pupil's read-only view of their own account; what a manager may see and touch
 * inside them is decided in service.ts, per pupil.
 */
import { Hono } from "hono";
import {
  CrmAccountLink,
  CrmAccountSearchQuery,
  CrmAssign,
  CrmLedgerQuery,
  CrmManagerCreate,
  CrmManagerUpdate,
  CrmProductCreate,
  CrmProductUpdate,
  CrmPurchaseCreate,
  CrmReportQuery,
  CrmStudentCreate,
  CrmStudentListQuery,
  CrmStudentUpdate,
  CrmTopupCreate,
  CrmTrialCreate,
  CrmTrialListQuery,
  CrmTrialUpdate,
} from "@sat/contracts";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, adminUser, crmAllUser, crmBoss, crmUser, getUser, type AuthEnv } from "../../middleware/auth";
import {
  assignStudents,
  createManager,
  createProduct,
  createPurchase,
  createStudent,
  createTopup,
  createTrial,
  dashboard,
  deleteLedgerRow,
  deleteStudent,
  exportLedgerCsv,
  legacyImport,
  legacyPreview,
  linkAccount,
  listLedger,
  listManagers,
  listProducts,
  listStudents,
  listTrials,
  myAccount,
  report,
  searchAccounts,
  studentProfile,
  unlinkAccount,
  updateManager,
  updateProduct,
  updateStudent,
  updateTrial,
} from "./service";

/** Money and pupils' phones: never cached by a browser or anything in between. */
const NO_STORE = { "cache-control": "private, no-store, max-age=0" };
const EMPTY = { ...NO_STORE, "content-type": "application/json" };

export const crmRoutes = new Hono<AuthEnv>()
  // Any signed-in user: their own balance and history, or `linked: false`
  .get("/me", activeUser, async (c) => c.json(await myAccount(getUser(c)), 200, NO_STORE))

  .get("/dashboard", crmUser, async (c) => c.json(await dashboard(getUser(c)), 200, NO_STORE))

  .get("/paid-accounts", crmUser, async c => c.json(await paidAccounts(getUser(c)), 200, NO_STORE))
  .get("/students/:student_id/subjects", crmUser, async c => c.json(await studentSubjects(getUser(c), pathInt(c, "student_id")), 200, NO_STORE))
  .post("/students/:student_id/platform-trial", crmUser, async c => c.json(await grantPlatformTrial(getUser(c), pathInt(c, "student_id")), 201, NO_STORE))
  // Pupils
  .get("/students", crmUser, validate("query", CrmStudentListQuery), async (c) =>
    c.json(await listStudents(getUser(c), c.req.valid("query")), 200, NO_STORE),
  )
  .post("/students", crmUser, validate("json", CrmStudentCreate), async (c) => {
    const { status, result } = await createStudent(getUser(c), c.req.valid("json"));
    return c.json(result, status, NO_STORE);
  })
  .get("/students/:student_id", crmUser, async (c) =>
    c.json(await studentProfile(getUser(c), pathInt(c, "student_id")), 200, NO_STORE),
  )
  .patch("/students/:student_id", crmUser, validate("json", CrmStudentUpdate), async (c) =>
    c.json(await updateStudent(getUser(c), pathInt(c, "student_id"), c.req.valid("json")), 200, NO_STORE),
  )
  .delete("/students/:student_id", adminUser, async (c) => {
    await deleteStudent(getUser(c), pathInt(c, "student_id"));
    return c.body(null, 204, EMPTY);
  })

  // Money
  .post("/students/:student_id/topups", crmUser, validate("json", CrmTopupCreate), async (c) => {
    const { status, result } = await createTopup(getUser(c), pathInt(c, "student_id"), c.req.valid("json"));
    return c.json(result, status, NO_STORE);
  })
  .post("/students/:student_id/purchases", crmUser, validate("json", CrmPurchaseCreate), async (c) => {
    const { status, result } = await createPurchase(getUser(c), pathInt(c, "student_id"), c.req.valid("json"));
    return c.json(result, status, NO_STORE);
  })

  // The platform account
  .post("/students/:student_id/account", crmUser, validate("json", CrmAccountLink), async (c) =>
    c.json(await linkAccount(getUser(c), pathInt(c, "student_id"), c.req.valid("json")), 200, NO_STORE),
  )
  .delete("/students/:student_id/account", crmBoss, async (c) => {
    await unlinkAccount(pathInt(c, "student_id"));
    return c.body(null, 204, EMPTY);
  })
  .get("/accounts", crmUser, validate("query", CrmAccountSearchQuery), async (c) =>
    c.json(await searchAccounts(c.req.valid("query").search), 200, NO_STORE),
  )

  // Trial lessons
  .post("/students/:student_id/trials", crmUser, validate("json", CrmTrialCreate), async (c) =>
    c.json(await createTrial(getUser(c), pathInt(c, "student_id"), c.req.valid("json")), 201, NO_STORE),
  )
  .get("/trials", crmUser, validate("query", CrmTrialListQuery), async (c) =>
    c.json(await listTrials(getUser(c), c.req.valid("query")), 200, NO_STORE),
  )
  .patch("/trials/:trial_id", crmUser, validate("json", CrmTrialUpdate), async (c) =>
    c.json(await updateTrial(getUser(c), pathInt(c, "trial_id"), c.req.valid("json")), 200, NO_STORE),
  )

  // The ledger and the reports
  .get("/ledger/export", crmUser, validate("query", CrmLedgerQuery), async (c) => {
    const { filename, body } = await exportLedgerCsv(getUser(c), c.req.valid("query"));
    return c.body(body, 200, {
      ...NO_STORE,
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
    });
  })
  .get("/ledger", crmUser, validate("query", CrmLedgerQuery), async (c) =>
    c.json(await listLedger(getUser(c), c.req.valid("query")), 200, NO_STORE),
  )
  .delete("/ledger/:entry_id", adminUser, async (c) => {
    await deleteLedgerRow(getUser(c), pathInt(c, "entry_id"));
    return c.body(null, 204, EMPTY);
  })
  .get("/reports", crmUser, validate("query", CrmReportQuery), async (c) =>
    c.json(await report(getUser(c), c.req.valid("query")), 200, NO_STORE),
  )

  // Products and prices
  .get("/products", crmUser, async (c) => c.json(await listProducts(), 200, NO_STORE))
  .post("/products", crmBoss, validate("json", CrmProductCreate), async (c) =>
    c.json(await createProduct(getUser(c), c.req.valid("json")), 201, NO_STORE),
  )
  .patch("/products/:product_id", crmBoss, validate("json", CrmProductUpdate), async (c) =>
    c.json(await updateProduct(getUser(c), pathInt(c, "product_id"), c.req.valid("json")), 200, NO_STORE),
  )

  // Managers
  .get("/managers", crmUser, async (c) => c.json(await listManagers(getUser(c)), 200, NO_STORE))
  .post("/managers/assign", crmAllUser, validate("json", CrmAssign), async (c) =>
    c.json(await assignStudents(c.req.valid("json")), 200, NO_STORE),
  )
  .post("/managers", crmBoss, validate("json", CrmManagerCreate), async (c) =>
    c.json(await createManager(getUser(c), c.req.valid("json")), 201, NO_STORE),
  )
  .patch("/managers/:manager_id", crmBoss, validate("json", CrmManagerUpdate), async (c) =>
    c.json(await updateManager(getUser(c), pathInt(c, "manager_id"), c.req.valid("json")), 200, NO_STORE),
  )

  // The old kassa journal
  .get("/legacy", adminUser, async (c) => c.json(await legacyPreview(), 200, NO_STORE))
  .post("/legacy/import", adminUser, async (c) => c.json(await legacyImport(getUser(c)), 200, NO_STORE));
