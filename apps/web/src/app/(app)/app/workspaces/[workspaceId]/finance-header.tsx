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
  actions,
  heading,
}: {
  workspaceId: string;
  userId: string;
  actions?: React.ReactNode;
  heading?: React.ReactNode;
  current: keyof typeof tabs;
}) {
  return (
    <WorkspaceTabs
      heading={heading ?? "Finances"}
      actions={actions}
      label="Finance views"
      tabs={tabs}
      workspaceId={workspaceId}
      userId={userId}
      current={current}
    />
  );
}
