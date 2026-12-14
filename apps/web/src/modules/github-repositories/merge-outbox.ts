import type { Client } from "pg";

type Database = Pick<Client, "query">;

async function isUnhealthy(db: Database, batchIds: string[]) {
  const { rows } = await db.query<{ unhealthy: boolean }>(
    "SELECT public.merge_outbox_unhealthy($1::uuid[]) AS unhealthy",
    [batchIds],
  );
  return rows[0]!.unhealthy;
}

export async function processMergeOutboxBatch(db: Database) {
  const unhealthyBefore = await isUnhealthy(db, []);
  const { rows } = await db.query<{ id: string; token: string | null }>(
    "SELECT id, token FROM public.merge_outbox_claim()",
  );
  let delivered = 0;
  for (const { id, token } of rows) {
    if (token === null) continue;
    try {
      const result = await db.query<{ delivered: boolean }>(
        "SELECT public.merge_outbox_process($1::uuid, $2::uuid) AS delivered",
        [id, token],
      );
      if (result.rows[0]!.delivered) delivered++;
    } catch {
      // The failed statement rolled back. If it actually committed before a connection failed,
      // or the lease expired, the token check keeps the retry from changing the event.
      await db.query("SELECT public.merge_outbox_retry($1::uuid, $2::uuid)", [id, token]);
    }
  }
  const unhealthyAfter = await isUnhealthy(
    db,
    rows.map(({ id }) => id),
  );
  return { selected: rows.length, delivered, unhealthy: unhealthyBefore || unhealthyAfter };
}

export async function requeueMergeOutboxEvent(db: Database, eventId: string, reason: string) {
  const { rows } = await db.query<{ requeued: boolean }>(
    "SELECT public.merge_outbox_requeue($1::uuid, $2::text) AS requeued",
    [eventId, reason],
  );
  return rows[0]!.requeued;
}
