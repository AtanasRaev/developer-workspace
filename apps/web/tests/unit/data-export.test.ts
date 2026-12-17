import { afterEach, describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { csvTextCell } from "@/lib/csv";
import { exportSelect } from "@/modules/data-export/fields";
import { exportJson, invoiceCsvRow, timeCsvRow } from "@/modules/data-export/serialization";
import { ExportZip, MAX_ZIP_BYTES } from "@/modules/data-export/zip";

const excluded = {
  User: ["addressVersion"],
  UserPreferences: [],
  Session: ["token", "userId"],
  Workspace: [],
  WorkspaceMember: ["membershipVersion", "onlineUntil", "shareOnlinePresence", "shareWorkStatus"],
  Project: ["budgetAmount", "budgetCurrency", "creationKey", "revision"],
  Client: [],
  ProjectRate: [],
  Task: ["completedAssignees", "creationKey", "revision"],
  TeamTaskAssignment: [],
  TimeEntry: ["creationKey", "revision"],
  TimeEntryPriceSegment: [],
  ProjectTimer: [],
  ProjectTimerSegment: [],
  TeamProjectTimer: ["activeUserId"],
  TeamProjectTimerSegment: [],
  CompletedTimerSession: ["startRequestKey"],
  ProjectTerminalToken: ["digest", "userId"],
  HerdrDevice: [
    "credentialDigest",
    "lastReceiptAt",
    "needsBaseline",
    "sequence",
    "streamId",
    "streamStartedAt",
  ],
  HerdrAssociation: [],
  Invoice: [],
  InvoiceLine: [],
  InvoicePayment: ["requestId"],
  InvoicePaymentReversal: [],
  ProjectGitHubRepository: ["binding"],
  ProjectRepositoryLink: ["creationFingerprint", "creationKey", "revision"],
  TaskPullRequestLink: ["creationFingerprint", "creationKey", "revision"],
  CompletedTimerSessionPullRequest: ["creationKey"],
} satisfies Record<keyof typeof exportSelect, string[]>;

describe("data export", () => {
  it("requires a redaction decision for every scalar field on an exported model", () => {
    for (const model of Object.keys(exportSelect) as (keyof typeof exportSelect)[]) {
      const select = exportSelect[model];
      const scalars = Object.keys(Prisma[`${model}ScalarFieldEnum`]);
      expect(
        [...Object.keys(select), ...excluded[model as keyof typeof excluded]].sort(),
        model,
      ).toEqual(scalars.sort());
    }
  });

  it("preserves exact UTC timestamps, decimals, and large integers in JSON", () => {
    expect(
      exportJson({
        amount: new Prisma.Decimal("999999999999999.12"),
        sequence: 9007199254740993n,
        at: new Date("2025-01-02T03:04:05+02:00"),
      }),
    ).toBe(
      '{"amount":"999999999999999.12","sequence":"9007199254740993","at":"2025-01-02T01:04:05.000Z"}',
    );
  });

  it.each(["=SUM(1,2)", " +1", "\rplain", "\tplain", "\u200b＠x", "-1"])(
    "protects CSV text %j",
    (value) => expect(csvTextCell(value)).toBe(`"'${value}"`),
  );

  it("uses the same CSV escaping for project and client names and keeps the timesheet format", () => {
    const startsAt = new Date("2025-01-02T00:00:00Z");
    const endsAt = new Date("2025-01-02T00:00:01Z");
    expect(timeCsvRow({ startsAt, endsAt, billable: null }, 'Project "A"')).toBe(
      '"Project ""A""",2025-01-02,1,false\r\n',
    );
    expect(
      invoiceCsvRow({
        id: "synthetic-id",
        number: 42n,
        projectName: "+Project",
        clientName: "Client, Inc.",
        currency: "EUR",
        total: new Prisma.Decimal("12.50"),
        createdAt: startsAt,
        finalizedAt: null,
      }),
    ).toBe(`synthetic-id,42,"'+Project","Client, Inc.",EUR,12.50,2025-01-02T00:00:00.000Z,\r\n`);
  });
});

describe("ZIP size limit", () => {
  let zip: ExportZip | undefined;
  afterEach(async () => {
    await zip?.close();
  });
  it("counts the central directory and rejects an oversize archive before streaming", async () => {
    zip = await ExportZip.create(new AbortController().signal);
    await zip.add("test.json", [" ".repeat(MAX_ZIP_BYTES - 40)]);
    await expect(zip.finish()).rejects.toMatchObject({ code: "DATA_EXPORT_LIMIT" });
  });
});
