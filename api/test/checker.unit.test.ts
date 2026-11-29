import { expect, test } from "bun:test";
import { resolve } from "node:path";
test("Checker and monitor checks in an isolated process", () => {
  const result = Bun.spawnSync(
    [process.execPath, "test", "./checks/checker.check.ts"],
    { cwd: resolve(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
  );
  if (result.exitCode !== 0)
    throw new Error(new TextDecoder().decode(result.stderr));
  expect(result.exitCode).toBe(0);
});
