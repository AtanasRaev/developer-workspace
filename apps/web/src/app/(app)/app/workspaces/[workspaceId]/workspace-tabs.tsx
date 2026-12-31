import { HistoryGuard } from "@/components/app/history-guard";
import { Tabs } from "@/components/ui/surfaces";

export function WorkspaceTabs({
  heading,
  label,
  tabs,
  workspaceId,
  userId,
  current,
}: {
  heading: string;
  label: string;
  tabs: Record<string, string>;
  workspaceId?: string;
  userId: string;
  current: string;
}) {
  return (
    <div>
      <HistoryGuard userId={userId} />
      <h1 className="text-2xl font-semibold tracking-tight">{heading}</h1>
      <Tabs label={label}>
        {Object.entries(tabs).map(([key, title]) => (
          <a
            key={key}
            href={workspaceId ? `/app/workspaces/${workspaceId}/${key}` : `/app/${key}`}
            aria-current={current === key ? "page" : undefined}
          >
            {title}
          </a>
        ))}
      </Tabs>
    </div>
  );
}
