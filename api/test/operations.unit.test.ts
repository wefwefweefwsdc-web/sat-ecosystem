import { expect, test } from "bun:test";
import { resolve } from "node:path";
// Module mocks live in a child process so the database-backed suite cannot inherit them.
test("operations route checks in an isolated process", () => {
  const result = Bun.spawnSync(
    [process.execPath, "test", "./checks/operations.check.ts"],
    { cwd: resolve(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
  );
  if (result.exitCode !== 0)
    throw new Error(new TextDecoder().decode(result.stderr));
  expect(result.exitCode).toBe(0);
});
