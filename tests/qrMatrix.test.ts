import { describe, expect, it } from "vitest";

import { buildQrSvgPath } from "../src/services/qrMatrix";

describe("buildQrSvgPath", () => {
  it("encodes a RiderLens share URL into a valid SVG path matrix", () => {
    const matrix = buildQrSvgPath("https://s.riderlens.app/AbCdEf1234567890");
    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect(matrix.path.startsWith("M")).toBe(true);
    expect(matrix.path.includes("z")).toBe(true);
  });

  it("changes output deterministically for distinct share URLs", () => {
    const first = buildQrSvgPath("https://s.riderlens.app/shareOne123456");
    const second = buildQrSvgPath("https://s.riderlens.app/shareTwo123456");
    expect(first.path).not.toEqual(second.path);
  });
});
