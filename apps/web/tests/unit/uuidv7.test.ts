import { describe, expect, it } from "vitest";
import { uuidv7 } from "@/lib/uuidv7";

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function timestampOf(id: string): number {
  return Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16);
}

describe("uuidv7", () => {
  it("returns a lowercase RFC 9562 version 7 string", () => {
    for (let i = 0; i < 100; i++) {
      expect(uuidv7()).toMatch(UUIDV7);
    }
  });

  it("uses the current time by default", () => {
    const before = Date.now();
    const ts = timestampOf(uuidv7());
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(Date.now());
  });

  it.each([0, 1, 255, 1_700_000_000_000, 2 ** 48 - 1])("encodes timestamp %d", (now) => {
    const id = uuidv7(now);
    expect(id).toMatch(UUIDV7);
    expect(timestampOf(id)).toBe(now);
  });

  it("encodes the timestamp big-endian in the first 48 bits", () => {
    expect(uuidv7(0).slice(0, 13)).toBe("00000000-0000");
    expect(uuidv7(0x0123456789ab).slice(0, 13)).toBe("01234567-89ab");
    expect(uuidv7(2 ** 48 - 1).slice(0, 13)).toBe("ffffffff-ffff");
  });

  it("orders values by timestamp", () => {
    const times = [0, 1, 1_000, 1_700_000_000_000, 1_700_000_000_001, 2 ** 48 - 1];
    const ids = times.map((t) => uuidv7(t));
    expect([...ids].sort()).toEqual(ids);
  });

  it("returns unique values", () => {
    const now = 1_700_000_000_000;
    const ids = new Set(Array.from({ length: 1000 }, () => uuidv7(now)));
    expect(ids.size).toBe(1000);
  });

  it.each([-1, 1.5, 2 ** 48, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects timestamp %d",
    (now) => {
      expect(() => uuidv7(now)).toThrow(RangeError);
    },
  );
});
