import { expect, test } from "bun:test";
import { safeReportPng } from "../packages/contracts/src/reports";

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=";
test("report screenshots must be bounded PNG data rather than arbitrary base64 or external URLs", () => {
  expect(safeReportPng("data:image/png;base64," + pixel)).toBe(true);
  for (const input of ["https://example.test/a.png", "data:image/svg+xml;base64," + pixel, "data:image/png;base64,aGVsbG8=", "data:image/png;base64,AA=AAAAA"])
    expect(safeReportPng(input)).toBe(false);
});
test("tiny uploads cannot advertise enormous decoded screenshot dimensions", () => {
  const data = Buffer.from(pixel, "base64");
  data.writeUInt32BE(100000, 16);
  data.writeUInt32BE(100000, 20);
  expect(safeReportPng("data:image/png;base64," + data.toString("base64"))).toBe(false);
  data.writeUInt32BE(4000, 16);
  data.writeUInt32BE(4000, 20);
  expect(safeReportPng("data:image/png;base64," + data.toString("base64"))).toBe(false);
});
