import { afterEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { csvTextCell } from "@/lib/csv";
import { exportSelect } from "@/modules/data-export/fields";
import { ExportRows } from "@/modules/data-export/rows";
import { exportJson, invoiceCsvRow, timeCsvRow } from "@/modules/data-export/serialization";
import { ExportZip, MAX_ZIP_BYTES } from "@/modules/data-export/zip";

const excluded = {
  User: ["addressVersion", "platformRole"],
  Feedback: ["adminNote", "submissionId"],
  UserPreferences: [],
  Session: ["token", "userId"],
  Workspace: [],
  WorkspaceMember: [
    "membershipVersion",
    "onlineUntil",
    "lastActiveHour",
    "shareLastActive",
    "shareOnlinePresence",
    "shareWorkStatus",
    "shareWorkProject",
  ],
  Project: ["budgetAmount", "budgetCurrency", "creationKey", "revision"],
  Client: [],
  ProjectRate: [],
  Task: ["completedAssignees", "creationKey", "revision"],
  TeamTaskAssignment: [],
  TimeEntry: ["creationKey", "revision", "completedSessionId"],
  TimeEntryPriceSegment: [],
  ProjectTimer: [],
  ProjectTimerSegment: [],
  TeamProjectTimer: ["activeUserId"],
  TeamProjectTimerSegment: [],
  CompletedTimerSession: ["startRequestKey", "revision"],
  ProjectTerminalToken: ["digest", "userId"],
  HerdrAgentProfile: ["workspaceId", "userId", "revision"],
  HerdrDevice: [
    "credentialDigest",
    "lastReceiptAt",
    "needsBaseline",
    "sequence",
    "streamId",
    "streamStartedAt",
  ],
  HerdrAlert: [],
  HerdrAssociation: [],
  Invoice: [],
  InvoiceLine: [],
  InvoicePayment: ["requestId"],
  InvoicePaymentReversal: [],
  ProjectGitHubRepository: [
    "binding",
    "appId",
    "installationId",
    "accountId",
    "accountType",
    "visibility",
    "lossReason",
    "listPermissions",
    "permissionsRevision",
    "recheckAt",
    "connectionId",
    // The following fields belong only to the connector's account export.
    "connectedBy",
    "githubUserId",
    "githubLogin",
    "repositoryRole",
    "sharingConfirmedBy",
    "sharingConfirmedAt",
    "sharingTextVersion",
  ],
  ProjectRepositoryLink: ["creationFingerprint", "creationKey", "revision"],
  TaskPullRequestLink: ["creationFingerprint", "creationKey", "revision"],
  CompletedTimerSessionPullRequest: ["creationKey", "connectionId", "accountId"],
  GitHubAttachment: [
    "accountId",
    "issueNodeId",
    "targetKey",
    "connectionRevision",
    "creationKey",
    "creationFingerprint",
    "createdBy",
    "removedAt",
    "removedBy",
  ],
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
        dueDate: new Date("2025-02-01"),
        finalizedAt: null,
      }),
    ).toBe(
      `synthetic-id,42,"'+Project","Client, Inc.",EUR,12.50,2025-01-02T00:00:00.000Z,,2025-02-01\r\n`,
    );
  });

  it.each([
    ["JPY", "12"],
    ["KRW", "12"],
    ["EUR", "12.00"],
  ] as const)("uses the invoice currency precision for %s", (currency, total) => {
    expect(
      invoiceCsvRow({
        id: "synthetic-id",
        number: null,
        projectName: "Project",
        clientName: "Client",
        currency,
        total: new Prisma.Decimal(12),
        createdAt: new Date("2025-01-02T00:00:00Z"),
        finalizedAt: null,
        dueDate: null,
      }).split(",")[5],
    ).toBe(total);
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

  it("checks the remaining UTF-8 bytes before allocating the next buffer", async () => {
    zip = await ExportZip.create(new AbortController().signal);
    const chunk = "é".repeat(100);
    const from = vi.spyOn(Buffer, "from");
    try {
      await expect(
        zip.add("test.json", [" ".repeat(MAX_ZIP_BYTES - 100), chunk]),
      ).rejects.toMatchObject({ code: "DATA_EXPORT_LIMIT" });
      expect(from.mock.calls.some(([input]) => input === chunk)).toBe(false);
    } finally {
      from.mockRestore();
    }
  });

  it("writes each JSON record in its own chunk", async () => {
    zip = await ExportZip.create(new AbortController().signal);
    const add = zip.add.bind(zip);
    const chunks: string[] = [];
    vi.spyOn(zip, "add").mockImplementation((name, input) =>
      add(
        name,
        (async function* () {
          for await (const chunk of input) {
            chunks.push(chunk);
            yield chunk;
          }
        })(),
      ),
    );
    const rows = new ExportRows(zip);
    const record = { assignees: Array.from({ length: 100 }, () => ({ name: "Synthetic name" })) };
    await rows.json("tasks", async () => [record, record]);
    expect(chunks).toHaveLength(4);
    expect(JSON.parse(chunks.join(""))).toEqual([record, record]);
  });

  it.each([20_000, 20_001])(
    "applies the record limit across two files with %i small records",
    async (count) => {
      zip = await ExportZip.create(new AbortController().signal);
      const rows = new ExportRows(zip);
      const read =
        (size: number) =>
        async ({ skip, take }: { skip: number; take: number }) =>
          Array.from({ length: Math.max(0, Math.min(take, size - skip)) }, () => ({
            synthetic: 1,
          }));

      await rows.json("first", read(10_000));
      const second = rows.json("second", read(count - 10_000));
      if (count === 20_000) {
        await second;
        expect(rows.counts).toEqual({ first: 10_000, second: 10_000 });
        expect(await zip.finish()).toBeLessThan(400_000);
      } else {
        await expect(second).rejects.toMatchObject({ code: "DATA_EXPORT_LIMIT" });
      }
    },
    15_000,
  );
});
