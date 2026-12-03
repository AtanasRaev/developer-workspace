import { CreateTimeEntryInput, TimeEntryIdParams, UpdateTimeEntryInput } from "@devws/contracts";
import { TimeEntryInstant } from "@devws/contracts/time-entry-values";
import { describe, expect, it } from "vitest";

const id = "01890000-0000-7000-8000-0000000000a1";
const startsAt = "2024-02-29T23:59:59Z";
const endsAt = "2024-03-01T00:00:00Z";

describe("time entry contracts", () => {
  it.each([startsAt, endsAt, "0001-01-01T00:00:00Z"])("accepts canonical UTC %s", (value) => {
    expect(TimeEntryInstant.parse(value)).toBe(value);
  });

  it.each([
    "0000-01-01T00:00:00Z",
    "2023-02-29T01:00:00Z",
    "2024-02-30T01:00:00Z",
    "2024-01-01T24:00:00Z",
    "2024-01-01T00:00:60Z",
    "2024-01-01T00:00Z",
    "2024-01-01T00:00:00.000Z",
    "2024-01-01T00:00:00.123Z",
    "2024-01-01T01:00:00+01:00",
    "2024-01-01T00:00:00",
    "2024-01-01T00:00:00z",
    " 2024-01-01T00:00:00Z",
  ])("rejects a noncanonical, invalid, or non-UTC timestamp %s", (value) => {
    expect(TimeEntryInstant.safeParse(value).success).toBe(false);
  });

  it("requires a complete positive interval and server-derives duration", () => {
    const create = { creationKey: id, startsAt, endsAt };
    const update = { revision: 1, startsAt, endsAt };
    expect(CreateTimeEntryInput.parse(create)).toEqual(create);
    expect(UpdateTimeEntryInput.parse(update)).toEqual(update);
    expect(CreateTimeEntryInput.safeParse({ ...create, durationSeconds: 1 }).success).toBe(false);
    expect(CreateTimeEntryInput.safeParse({ ...create, startsAt: endsAt }).success).toBe(false);
    expect(
      UpdateTimeEntryInput.safeParse({ ...update, endsAt: "2020-01-01T00:00:00Z" }).success,
    ).toBe(false);
    expect(UpdateTimeEntryInput.safeParse({ revision: 1, startsAt }).success).toBe(false);
    expect(UpdateTimeEntryInput.safeParse({ ...update, revision: -1 }).success).toBe(false);
    expect(UpdateTimeEntryInput.safeParse({ ...update, projectId: id }).success).toBe(false);
  });

  it("requires scoped UUID path parameters", () => {
    const params = { id, projectId: id, entryId: id };
    expect(TimeEntryIdParams.parse(params)).toEqual(params);
    expect(TimeEntryIdParams.safeParse({ ...params, entryId: "unknown" }).success).toBe(false);
  });

  it("accepts only a boolean billable flag and disallows client prices", () => {
    const create = { creationKey: id, startsAt, endsAt };
    const update = { revision: 1, startsAt, endsAt };
    for (const billable of [true, false]) {
      expect(CreateTimeEntryInput.parse({ ...create, billable }).billable).toBe(billable);
      expect(UpdateTimeEntryInput.parse({ ...update, billable }).billable).toBe(billable);
    }
    expect(CreateTimeEntryInput.safeParse({ ...create, billable: "false" }).success).toBe(false);
    expect(UpdateTimeEntryInput.safeParse({ ...update, billable: null }).success).toBe(false);
    expect(UpdateTimeEntryInput.safeParse({ ...update, rateAmount: "5.0000" }).success).toBe(false);
  });
});
