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

  it.each([
    [new Date(NaN), sunsetAt],
    [deprecatedAt, new Date(NaN)],
    [sunsetAt, deprecatedAt],
  ])("rejects invalid date order or invalid dates", (deprecation, sunset) => {
    expect(() => deprecationHeaders(deprecation, sunset)).toThrow(RangeError);
  });
});
