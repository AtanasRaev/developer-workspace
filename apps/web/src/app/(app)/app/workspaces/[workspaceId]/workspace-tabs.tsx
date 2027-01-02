import { PageHead } from "@/components/app/shell/page-head";
import { HistoryGuard } from "@/components/app/history-guard";
import { Tabs } from "@/components/ui/surfaces";

import { Icon, type IconName } from "@/components/ui/icon";
const icons: Record<string, IconName> = {
  finances: "grid-2x2",
  invoices: "tasks",
  clients: "clients",
  budgets: "wallet",
  "development-cost-report": "report",
  team: "team",
  "team/invitations": "feedback",
  "team/sharing": "layers",
  "team/management": "settings",
  teams: "team",
  "teams/invitations": "feedback",
};
export function WorkspaceTabs({
  heading,
  actions,
  label,
  tabs,
  workspaceId,
  userId,
  current,
  guardedByWorkPage,
}: {
  actions?: React.ReactNode;
  heading: React.ReactNode;
  label: string;
  tabs: Record<string, React.ReactNode>;
  workspaceId?: string;
  userId: string;
  current: string;
  guardedByWorkPage?: boolean;
}) {
  return (
    <div className="min-w-0">
      {!guardedByWorkPage && <HistoryGuard userId={userId} />}
      {typeof heading === "string" ? <PageHead title={heading} actions={actions} /> : heading}
      <Tabs label={label}>
        {Object.entries(tabs).map(([key, title]) => (
          <a
            key={key}
            href={
              key.startsWith("/app/")
                ? key
                : workspaceId
                  ? `/app/workspaces/${workspaceId}/${key}`
                  : `/app/${key}`
            }
            aria-current={current === key ? "page" : undefined}
          >
            {icons[key] && <Icon name={icons[key]} />}
            {title}
          </a>
        ))}
      </Tabs>
    </div>
  );
}
