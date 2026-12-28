import "server-only";
import { CompletedTaskAssignees, InvoiceRateBreakdown } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { budgetSelect, exportSelect as fields } from "./fields";
import { measureRows, type ExportRows } from "./rows";
import { INVOICE_CSV_HEADER, TIME_CSV_HEADER, invoiceCsvRow, timeCsvRow } from "./serialization";

export async function writeWorkspaceRows(
  db: Prisma.TransactionClient,
  rows: ExportRows,
  workspaceId: string,
  userId: string,
  owner: boolean,
) {
  const scope = { workspaceId };
  await rows.json(
    "workspace",
    (page) =>
      db.workspace.findMany({
        ...page,
        where: { id: workspaceId },
        orderBy: { id: "asc" },
        select: fields.Workspace,
      }),
    undefined,
    measureRows(
      db,
      Prisma.sql`
      SELECT octet_length(name) + octet_length(slug) AS bytes
      FROM "Workspace" WHERE id = ${workspaceId}::uuid ORDER BY id
    `,
    ),
  );
  await rows.json("projects", (page) =>
    db.project.findMany({
      ...page,
      where: scope,
      orderBy: { id: "asc" },
      select: fields.Project,
    }),
  );
  await rows.json("clients", (page) =>
    db.client.findMany({
      ...page,
      where: scope,
      orderBy: { id: "asc" },
      select: fields.Client,
    }),
  );
  await rows.json("rates", (page) =>
    db.projectRate.findMany({
      ...page,
      where: scope,
      orderBy: { id: "asc" },
      select: fields.ProjectRate,
    }),
  );
  await rows.json(
    "tasks",
    (page) =>
      db.task.findMany({
        ...page,
        where: scope,
        orderBy: { id: "asc" },
        select: { ...fields.Task, completedAssignees: true },
      }),
    ({ completedAssignees, ...task }) => ({
      ...task,
      completedAssignees:
        completedAssignees === null ? null : CompletedTaskAssignees.parse(completedAssignees),
    }),
    measureRows(
      db,
      Prisma.sql`
      SELECT (octet_length(title) + coalesce(octet_length(description), 0)
        + coalesce(octet_length("completedAssignees"::text), 0)) AS bytes
      FROM "Task" WHERE "workspaceId" = ${workspaceId}::uuid ORDER BY id
    `,
    ),
  );
  await rows.json("taskAssignments", (page) =>
    db.teamTaskAssignment.findMany({
      ...page,
      where: scope,
      orderBy: [{ projectId: "asc" }, { taskId: "asc" }],
      select: fields.TeamTaskAssignment,
    }),
  );
  await rows.json("timeEntries", (page) =>
    db.timeEntry.findMany({
      ...page,
      where: scope,
      orderBy: { id: "asc" },
      select: { ...fields.TimeEntry, taskId: owner, description: owner },
    }),
  );
  await rows.json("timeEntryPriceSegments", (page) =>
    db.timeEntryPriceSegment.findMany({
      ...page,
      where: scope,
      orderBy: [{ entryId: "asc" }, { startsAt: "asc" }],
      select: fields.TimeEntryPriceSegment,
    }),
  );
  await rows.json(
    "invoices",
    (page) =>
      db.invoice.findMany({
        ...page,
        where: scope,
        orderBy: { id: "asc" },
        select: fields.Invoice,
      }),
    (invoice) => ({ ...invoice, dueDate: invoice.dueDate?.toISOString().slice(0, 10) ?? null }),
  );
  await rows.json(
    "invoiceLines",
    (page) =>
      db.invoiceLine.findMany({
        ...page,
        where: scope,
        orderBy: { sourceEntryId: "asc" },
        select: { ...fields.InvoiceLine, text: owner },
      }),
    ({ rateBreakdown, ...line }) => ({
      ...line,
      rateBreakdown: InvoiceRateBreakdown.parse(rateBreakdown),
    }),
    measureRows(
      db,
      Prisma.sql`
      SELECT octet_length("rateBreakdown"::text) + ${owner ? Prisma.sql`coalesce(octet_length("text"), 0)` : Prisma.sql`0`} AS bytes
      FROM "InvoiceLine" WHERE "workspaceId" = ${workspaceId}::uuid ORDER BY "sourceEntryId"
    `,
    ),
  );
  await rows.json("payments", (page) =>
    db.invoicePayment.findMany({
      ...page,
      where: scope,
      orderBy: { id: "asc" },
      select: fields.InvoicePayment,
    }),
  );
  await rows.json("paymentReversals", (page) =>
    db.invoicePaymentReversal.findMany({
      ...page,
      where: scope,
      orderBy: { id: "asc" },
      select: fields.InvoicePaymentReversal,
    }),
  );
  await rows.json(
    "members",
    (page) =>
      db.workspaceMember.findMany({
        ...page,
        where: scope,
        orderBy: { userId: "asc" },
        select: { workspaceId: true, userId: true, role: true, user: { select: { name: true } } },
      }),
    undefined,
    measureRows(
      db,
      Prisma.sql`
      SELECT octet_length(u.name) AS bytes
      FROM "WorkspaceMember" m JOIN "User" u ON u.id = m."userId"
      WHERE m."workspaceId" = ${workspaceId}::uuid ORDER BY m."userId"
    `,
    ),
  );
  await rows.json("githubRepositories", (page) =>
    db.projectGitHubRepository.findMany({
      ...page,
      where: scope,
      orderBy: { projectId: "asc" },
      select: fields.ProjectGitHubRepository,
    }),
  );
  await rows.json("repositoryLinks", (page) =>
    db.projectRepositoryLink.findMany({
      ...page,
      where: scope,
      orderBy: { id: "asc" },
      select: fields.ProjectRepositoryLink,
    }),
  );
  await rows.json("taskPullRequestLinks", (page) =>
    db.taskPullRequestLink.findMany({
      ...page,
      where: scope,
      orderBy: { id: "asc" },
      select: fields.TaskPullRequestLink,
    }),
  );
  await rows.json("completedTimerSessions", (page) =>
    db.completedTimerSession.findMany({
      ...page,
      where: scope,
      orderBy: { id: "asc" },
      select: { ...fields.CompletedTimerSession, taskId: owner, description: owner },
    }),
  );
  await rows.json("completedTimerSessionPullRequests", (page) =>
    db.completedTimerSessionPullRequest.findMany({
      ...page,
      where: scope,
      orderBy: { id: "asc" },
      select: fields.CompletedTimerSessionPullRequest,
    }),
  );
  const personal = await db.workspace.findFirst({
    where: { id: workspaceId, type: "PERSONAL", ownerId: userId },
    select: { id: true },
  });
  if (personal) {
    await rows.json("herdrProfiles", (page) =>
      db.herdrAgentProfile.findMany({
        ...page,
        where: { workspaceId, userId },
        orderBy: { id: "asc" },
        select: fields.HerdrAgentProfile,
      }),
    );
    await rows.json(
      "herdrProfileCounts",
      ({ skip, take }) => db.$queryRaw<
        { deviceId: string; profileId: string | null; sessions: number; open: number }[]
      >`
     SELECT s."deviceId",s."profileId", count(*)::int AS sessions,count(*) FILTER(WHERE NOT s.ended AND s."releasedAt" IS NULL)::int AS open
     FROM "HerdrAgentSession" s JOIN "HerdrDevice" d ON d."workspaceId"=s."workspaceId" AND d.id=s."deviceId"
     WHERE d."workspaceId"=${workspaceId}::uuid AND d."userId"=${userId}::uuid
     GROUP BY s."deviceId",s."profileId" ORDER BY s."deviceId",s."profileId" LIMIT ${take} OFFSET ${skip}`,
    );
  }
  await rows.json("herdrAssociations", async (page) => {
    if (!personal) return [];
    const links = await db.herdrAssociation.findMany({
      ...page,
      where: { workspaceId, userId },
      orderBy: { id: "asc" },
      select: fields.HerdrAssociation,
    });
    if (!links.length) return links;
    const runs = await db.herdrAgentSession.findMany({
      where: {
        workspaceId,
        device: {
          userId,
          member: { role: "OWNER", workspace: { type: "PERSONAL", ownerId: userId } },
        },
        OR: links.map(({ deviceId, agentSessionId, streamId }) => ({
          deviceId,
          agentSessionId,
          firstStreamId: streamId,
        })),
      },
      select: { deviceId: true, agentSessionId: true, firstStreamId: true },
    });
    return links.map(({ automatic, ...link }) =>
      runs.some(
        (run) =>
          run.deviceId === link.deviceId &&
          run.agentSessionId === link.agentSessionId &&
          run.firstStreamId === link.streamId,
      )
        ? { ...link, durable: true, origin: automatic ? "automatic" : "manual" }
        : link,
    );
  });

  await rows.json("budgets", (page) =>
    db.project.findMany({
      ...page,
      where: { ...scope, budgetAmount: { not: null } },
      orderBy: { id: "asc" },
      select: budgetSelect,
    }),
  );
  await rows.csv(
    "timeEntries",
    TIME_CSV_HEADER,
    (page) =>
      db.timeEntry.findMany({
        ...page,
        where: scope,
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        select: {
          startsAt: true,
          endsAt: true,
          billable: true,
          project: { select: { name: true } },
        },
      }),
    (entry) => timeCsvRow(entry, entry.project.name),
  );
  await rows.csv(
    "invoices",
    INVOICE_CSV_HEADER,
    (page) =>
      db.invoice.findMany({
        ...page,
        where: scope,
        orderBy: { id: "asc" },
        select: fields.Invoice,
      }),
    invoiceCsvRow,
  );
}

export function writeAttachmentRows(
  db: Prisma.TransactionClient,
  rows: ExportRows,
  workspaceId: string,
) {
  return rows.json("githubAttachments", (page) =>
    db.gitHubAttachment.findMany({
      ...page,
      where: { workspaceId, removedAt: null },
      orderBy: { id: "asc" },
      select: fields.GitHubAttachment,
    }),
  );
}
