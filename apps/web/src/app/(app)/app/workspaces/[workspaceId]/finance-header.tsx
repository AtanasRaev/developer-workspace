import { HistoryGuard } from "@/components/app/history-guard";
import { Tabs } from "@/components/ui/surfaces";

const tabs = {
  finances: "Overview",
  invoices: "Invoices",
  clients: "Clients",
  budgets: "Budgets",
  "development-cost-report": "Reports",
};

export function FinanceHeader({
  workspaceId,
  userId,
  current,
}: {
  workspaceId: string;
  userId: string;
  current: keyof typeof tabs;
}) {
  return (
    <div>
      <HistoryGuard userId={userId} />
      <h1 className="text-2xl font-semibold tracking-tight">Finances</h1>
      <Tabs label="Finance views">
        {Object.entries(tabs).map(([key, title]) => (
          <a
            key={key}
            href={`/app/workspaces/${workspaceId}/${key}`}
            aria-current={current === key ? "page" : undefined}
          >
            {title}
          </a>
        ))}
      </Tabs>
    </div>
  );
}
