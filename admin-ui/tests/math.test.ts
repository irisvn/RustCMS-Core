// The formula parser (lib/math.ts) against the cases shared with the server
// (features/rich_text/math.rs): same MathML, same plain text, same errors.
import { describe, expect, it } from "vitest";
import cases from "../../fixtures/math/cases.json";
import { FormulaError, MAX_FORMULA, mathmlOf, parseFormula, plainOf } from "@/lib/math";

describe("formulas", () => {
  it.each(cases.valid.map((c) => [c.latex, c] as const))("reads %s", (_, c) => {
    const tree = parseFormula(c.latex);
    expect(mathmlOf(tree)).toBe(c.mathml);
    expect(plainOf(tree)).toBe(c.plain);
  });

  it.each(cases.invalid.map((c) => [c.latex, c] as const))("refuses %s", (_, c) => {
    let error: unknown;
    try {
      parseFormula(c.latex);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FormulaError);
    expect([(error as FormulaError).code, (error as FormulaError).at]).toEqual([c.error, c.at]);
  });

  it("counts characters, not UTF-16 units", () => {
    expect(() => parseFormula("π".repeat(MAX_FORMULA))).not.toThrow();
    expect(() => parseFormula("1".repeat(MAX_FORMULA + 1))).toThrow(FormulaError);
    // A character outside the BMP is one character: the error points at it.
    expect(() => parseFormula("1 + 😀")).toThrow(expect.objectContaining({ code: "unexpected_character", at: 5 }));
  });
});
