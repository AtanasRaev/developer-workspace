import { priceInterval } from "@/modules/finance/pricing";
import { describe, expect, it } from "vitest";

const utc = (time: string) => new Date(`2025-01-01T00:00:${time}Z`);
const rate = (at: string, revision: number, amount: string, currency: "USD" | "EUR" = "USD") => ({
  effectiveAt: utc(at),
  revision,
  amount,
  currency,
});

describe("whole-second price segments", () => {
  it("uses the last effective rate at the start of each second and breaks exact ties by revision", () => {
    const rates = [
      rate("01.000", 1, "15.0000"),
      rate("01.001", 7, "30.0000"),
      rate("01.999", 2, "12.0000"),
      rate("01.999", 3, "0.0000", "EUR"),
      rate("03.000", 4, "22.0000", "EUR"),
    ];
    expect(priceInterval({ startsAt: utc("00"), endsAt: utc("03") }, rates)).toEqual([
      {
        startsAt: utc("00"),
        endsAt: utc("01"),
        rateAmount: null,
        currency: null,
        rateRevision: null,
      },
      {
        startsAt: utc("01"),
        endsAt: utc("02"),
        rateAmount: "15.0000",
        currency: "USD",
        rateRevision: 1,
      },
      {
        startsAt: utc("02"),
        endsAt: utc("03"),
        rateAmount: "0.0000",
        currency: "EUR",
        rateRevision: 3,
      },
    ]);
    expect(rates[2]?.effectiveAt).toEqual(utc("01.999"));
  });

  it("uses the highest revision for rates at the exact first instant", () => {
    const rates = [rate("01.000", 1, "1.0000"), rate("01.000", 2, "2.0000")];
    expect(priceInterval({ startsAt: utc("01"), endsAt: utc("02") }, rates)).toEqual([
      {
        startsAt: utc("01"),
        endsAt: utc("02"),
        rateAmount: "2.0000",
        currency: "USD",
        rateRevision: 2,
      },
    ]);
  });

  it("keeps the previous rate until the next UTC second before the Unix epoch", () => {
    const startsAt = new Date("1969-12-31T23:59:58Z");
    const endsAt = new Date("1970-01-01T00:00:00Z");
    const [missing, priced] = priceInterval({ startsAt, endsAt }, [
      { ...rate("00.000", 1, "1.0000"), effectiveAt: new Date("1969-12-31T23:59:58.999Z") },
    ]);
    expect(missing).toMatchObject({
      startsAt,
      endsAt: new Date("1969-12-31T23:59:59Z"),
      rateAmount: null,
    });
    expect(priced).toMatchObject({
      startsAt: new Date("1969-12-31T23:59:59Z"),
      endsAt,
      rateAmount: "1.0000",
    });
  });
});
