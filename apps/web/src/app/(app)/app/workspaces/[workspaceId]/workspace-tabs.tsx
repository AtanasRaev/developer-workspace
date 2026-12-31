import Link from "next/link";
import { HistoryGuard } from "@/components/app/history-guard";
import { Tabs } from "@/components/ui/surfaces";

export function WorkspaceTabs({
  heading,
  label,
  tabs,
  workspaceId,
  userId,
  current,
  clientLinks,
  guardedByWorkPage,
}: {
  heading: React.ReactNode;
  label: string;
  tabs: Record<string, React.ReactNode>;
  workspaceId?: string;
  userId: string;
  current: string;
  clientLinks?: string[];
  guardedByWorkPage?: boolean;
}) {
  return (
    <div className="min-w-0">
      {!guardedByWorkPage && <HistoryGuard userId={userId} />}
      {typeof heading === "string" ? (
        <h1 className="text-2xl font-semibold tracking-tight">{heading}</h1>
      ) : (
        heading
      )}
      <Tabs label={label}>
        {Object.entries(tabs).map(([key, title]) =>
          clientLinks?.includes(key) ? (
            <Link href={key} prefetch={false} key={key}>
              {title}
            </Link>
          ) : (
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
              {title}
            </a>
          ),
        )}
      </Tabs>
    </div>
  );
}
