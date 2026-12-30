import { WorkspaceTabs } from "./workspace-tabs";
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
    <WorkspaceTabs
      heading="Finances"
      label="Finance views"
      tabs={tabs}
      workspaceId={workspaceId}
      userId={userId}
      current={current}
    />
  );
}
