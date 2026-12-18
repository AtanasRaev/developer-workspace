import { describe, expect, it } from "vitest";
import { deprecationHeaders } from "@/lib/api/deprecation";

describe("deprecationHeaders", () => {
  const deprecatedAt = new Date("2026-01-01T00:00:00.500Z");
  const sunsetAt = new Date("2026-07-01T00:00:00Z");

  it("uses structured field seconds and an HTTP date", () => {
    const headers = deprecationHeaders(deprecatedAt, sunsetAt);
    expect(headers.get("Deprecation")).toBe("@1767225600");
    expect(headers.get("Sunset")).toBe("Wed, 01 Jul 2026 00:00:00 GMT");
  });

  it("accepts the first and last four-digit sunset years", () => {
    for (const year of ["0000", "9999"]) {
      const date = new Date(`${year}-01-01T00:00:00Z`);
      expect(deprecationHeaders(date, date).get("Sunset")).toContain(`Jan ${year} 00:00:00 GMT`);
    }
  });

  it.each([
    [new Date(NaN), sunsetAt],
    [deprecatedAt, new Date(NaN)],
    [sunsetAt, deprecatedAt],
    [new Date("-000002-01-01T00:00:00Z"), new Date("-000001-01-01T00:00:00Z")],
    [deprecatedAt, new Date("+010000-01-01T00:00:00Z")],
  ])("rejects invalid date order or invalid dates", (deprecation, sunset) => {
    expect(() => deprecationHeaders(deprecation, sunset)).toThrow(RangeError);
  });
});
