import { randomUUID } from "node:crypto";
import { withTestDatabase } from "./test-db";

export async function seed(id: string, extraDrafts = false) {
  const client = randomUUID(),
    other = randomUUID(),
    project = randomUUID(),
    archived = randomUUID();
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Client" (id,"workspaceId",name,"updatedAt") VALUES ($1,$3,'Vale',now()),($2,$3,'vale',now())`,
      [client, other, id],
    );
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId","creationKey",name,"clientId","updatedAt","archivedAt")
 VALUES ($1,$3,gen_random_uuid(),'Harbour',$4,now(),null),
 (gen_random_uuid(),$3,gen_random_uuid(),'HARBOUR',$5,now(),now()),
 ($2,$3,gen_random_uuid(),'harbour',$5,now(),now())`,
      [project, archived, id, client, other],
    );
    async function work(pid: string, date: string, code: string | null, mixed = false) {
      const entry = randomUUID();
      await db.query("BEGIN");
      await db.query(
        `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
  VALUES ($1,$2,$3,gen_random_uuid(),$4,$4::timestamptz+interval '2 hours',true,now())`,
        [entry, id, pid, date],
      );
      await db.query(
        `INSERT INTO "TimeEntryPriceSegment" ("workspaceId","entryId","startsAt","endsAt","rateAmount",currency,"rateRevision")
  SELECT $1,id,"startsAt"+n*interval '1 hour',"startsAt"+(n+1)*interval '1 hour',
  case when $3::"ProjectCurrency" is null then null when n=0 then 45.1234 else 36 end,case when n=0 then $3::"ProjectCurrency" else $4::"ProjectCurrency" end,case when $3::"ProjectCurrency" is null then null else 1 end
  FROM "TimeEntry",generate_series(0,1) n WHERE id=$2`,
        [id, entry, code, mixed ? "JPY" : code],
      );
      await db.query("COMMIT");
    }
    await work(project, "2025-03-02 12:00Z", "EUR");
    await work(project, "2025-03-09 12:00Z", null);
    await work(project, "2025-03-15 12:00Z", "EUR", true);
    await work(archived, "2025-03-30 00:00Z", "JPY");
    await work(project, "2025-03-31 20:00Z", "EUR");
    await work(project, "2025-10-26 00:00Z", "EUR");
    for (const n of [...(extraDrafts ? [0, 0] : []), 0, 1, 2, 3]) {
      const invoice = randomUUID();
      await db.query(
        `INSERT INTO "Invoice" (id,"workspaceId","projectId","clientId","projectName","clientName",currency,total,"createdAt","dueDate")
   VALUES ($1,$2,$3,$4,'Port','Valley','EUR',100,'2025-03-03',$5)`,
        [invoice, id, project, client, n === 3 ? null : "2025-03-22"],
      );
      await db.query(
        `INSERT INTO "InvoiceLine" ("workspaceId","sourceEntryId","invoiceId","sourceRevision","startsAt","endsAt","durationSeconds",amount,"rateBreakdown")
    VALUES ($1,gen_random_uuid(),$2,0,'2025-03-03','2025-03-03 01:00Z',3600,100,'[{"hourlyRate":"100.0000","billableSeconds":3600,"amount":"100.00"}]')`,
        [id, invoice],
      );
      if (!n) continue;
      await db.query(
        `UPDATE "Invoice" SET number=$2,"finalizedAt"='2025-03-04'::timestamptz+$2::bigint*interval '1 day' WHERE id=$1`,
        [invoice, n],
      );
      await db.query(
        `INSERT INTO "InvoicePayment" ("workspaceId","invoiceId","requestId",amount,"paymentDate")
    VALUES ($1,$2,gen_random_uuid(),$3,'2025-03-12')`,
        [id, invoice, n === 1 ? 20 : 100],
      );
      if (n === 3) {
        await db.query(
          `INSERT INTO "InvoicePaymentReversal" ("workspaceId","invoiceId","paymentId")
    SELECT "workspaceId","invoiceId",id FROM "InvoicePayment" WHERE "invoiceId"=$1`,
          [invoice],
        );
        await db.query(
          `UPDATE "InvoicePaymentReversal" SET "recordedAt"='2025-04-04' WHERE "invoiceId"=$1`,
          [invoice],
        );
      }
    }
  });
  return { client, project, other, archived };
}
