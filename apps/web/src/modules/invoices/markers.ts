import "server-only";
import type { EntryInvoice } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";

const { sql, empty } = Prisma;

// History groups intervals by session. Only show one invoice if it claims all of them.
export async function invoiceMarkers(
  db: Prisma.TransactionClient,
  workspaceId: string,
  entries: string[],
  sessions: string[] = [],
) {
  const markers = new Map<string, EntryInvoice>();
  if (!entries.length && !sessions.length) return markers;
  const rows = await db.$queryRaw<
    { id: string; session: boolean; invoiceId: string; number: string | null; changed: boolean }[]
  >`
    WITH sources AS (
      ${
        entries.length
          ? sql`SELECT id, revision, id AS key, false AS session FROM "TimeEntry"
        WHERE "workspaceId"=${workspaceId}::uuid AND id = ANY(${entries}::uuid[])`
          : empty
      }
      ${entries.length && sessions.length ? sql`UNION ALL` : empty}
      ${
        sessions.length
          ? sql`SELECT id, revision, "completedSessionId" AS key,true AS session FROM "TimeEntry"
        WHERE "workspaceId"=${workspaceId}::uuid AND "completedSessionId" = ANY(${sessions}::uuid[])`
          : empty
      }
    )
    SELECT e.key AS id,e.session,min(i.id::text) AS "invoiceId",min(i.number)::text AS number,
      bool_or(e.revision<>l."sourceRevision") AS changed
    FROM sources e LEFT JOIN "InvoiceLine" l ON l."workspaceId"=${workspaceId}::uuid AND l."sourceEntryId"=e.id
    LEFT JOIN "Invoice" i ON i."workspaceId"=l."workspaceId" AND i.id=l."invoiceId"
    GROUP BY e.session,e.key HAVING count(i.id)=count(*) AND count(DISTINCT i.id)=1`;
  for (const { id, session, invoiceId, number, changed } of rows) {
    markers.set(session ? "session/" + id : id, {
      id: invoiceId,
      number,
      state: number === null ? "draft" : "finalized",
      changed,
    });
  }
  return markers;
}
