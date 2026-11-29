import { describe, expect, test } from "bun:test";
import { QuestionOptionInput } from "@sat/contracts";
import { toOptions } from "../src/modules/attempts/service";

describe("option image_width", () => {
  test("a chosen size is kept on save", () => {
    const opt = QuestionOptionInput.parse({ id: "A", text: "", image_url: "x.png", image_width: "25%" });
    expect(opt.image_width).toBe("25%");
    expect(QuestionOptionInput.parse({ id: "A", text: "", image_width: "120px" }).image_width).toBe("120px");
  });

  test("an option without one keeps the four keys it always had", () => {
    const opt = QuestionOptionInput.parse({ id: "A", text: "a" });
    expect(JSON.parse(JSON.stringify(opt))).toEqual({ id: "A", text: "a", image_url: null, image_alt: null });
  });

  test("anything that is not NN% or NNpx is dropped, not stored", () => {
    for (const bad of ["25%;background:red", "1000%", "wide", ""]) {
      const opt = QuestionOptionInput.parse({ id: "A", text: "", image_width: bad });
      expect("image_width" in JSON.parse(JSON.stringify(opt))).toBe(false);
    }
  });

  test("the exam serializer passes the size through, and only when there is one", () => {
    expect(toOptions([{ id: "A", text: "", image_width: "50%" }])).toEqual([
      { id: "A", text: "", image_url: null, image_alt: null, image_width: "50%" },
    ]);
    const [legacy] = toOptions([{ id: "B", text: "b" }]) as Record<string, unknown>[];
    expect(Object.keys(legacy!)).toEqual(["id", "text", "image_url", "image_alt"]);
  });
});
