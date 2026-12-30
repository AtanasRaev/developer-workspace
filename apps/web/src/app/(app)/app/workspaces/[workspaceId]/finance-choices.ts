import { ownerRead } from "@/modules/finance/owner-read";
import { invoiceClock } from "@/modules/invoices/clock";
import type { Principal } from "@/modules/workspaces/authorization";
import { loadProjectPage } from "./projects/page-data";

export function financeChoices(principal: Principal, workspaceId: string) {
  return loadProjectPage(() =>
    ownerRead(principal, workspaceId, async (db, id, userId) => {
      const where = { workspaceId: id };
      const orderBy = [{ name: "asc" }, { id: "asc" }] as const;
      return {
        clock: await invoiceClock(db, userId, "read"),
        projects: await db.project.findMany({
          where,
          orderBy: [...orderBy],
          select: { id: true, name: true, archivedAt: true, clientId: true },
        }),
        clients: await db.client.findMany({
          where,
          orderBy: [...orderBy],
          select: { id: true, name: true },
        }),
      };
    }),
  );
}
