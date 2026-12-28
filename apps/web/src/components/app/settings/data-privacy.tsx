import type { WorkspaceListItem } from "@devws/contracts";
import { WorkspacePageLinks } from "../workspace-page-links";
import { WORKSPACE_ROLE_LABELS } from "../workspace-role-labels";
import { Panel, Row } from "./panels";
import { Download } from "./download";

export function DataPrivacy({
  items,
  after,
  nextCursor,
}: {
  items: WorkspaceListItem[];
  after?: string;
  nextCursor: string | null;
}) {
  const teams = items.filter((item) => item.type === "TEAM");
  const canExport = ({ role }: WorkspaceListItem) => role === "OWNER" || role === "ADMIN";
  return (
    <>
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Data exports" icon="folders">
          <Row
            title="Personal data"
            hint="The ZIP file contains your profile, preferences, sessions, memberships, time entries, timers, assigned tasks, CLI token details, Herdr device details and feedback."
          >
            <Download />
          </Row>
          <div className="grid gap-2 px-5 py-4">
            <h3 className="font-medium">Workspace export</h3>
            <p className="text-muted-foreground">
              The ZIP file includes projects, tasks, time entries, financial records and member
              details.
            </p>
          </div>
          <ul aria-label="Workspaces for export" className="divide-y">
            {items.filter(canExport).map(({ id, name, role }) => (
              <li key={id}>
                <Row
                  title={
                    <a
                      className="underline underline-offset-4"
                      href={`/app/workspaces/${id}/settings`}
                    >
                      {name}
                    </a>
                  }
                  hint={WORKSPACE_ROLE_LABELS[role]}
                >
                  <Download workspaceId={id} />
                </Row>
              </li>
            ))}
          </ul>
          {items
            .filter((item) => !canExport(item))
            .map(({ id, name }) => (
              <Row key={id} title={name} hint="The Owner can export this workspace." />
            ))}
          {!items.length && <p className="px-5 py-4">No workspaces on this page.</p>}
          <p className="px-5 py-4 text-muted-foreground">
            The download limit is 4 MB or 20,000 records. The file contains private data.
          </p>
        </Panel>
        <div className="grid min-w-0 gap-5">
          <Panel title="Team sharing" icon="team">
            <p className="px-5 py-4">Sharing is off until you turn it on for each Team.</p>
            {teams.map(({ id, name, role }) => (
              <Row key={id} title={name} hint={WORKSPACE_ROLE_LABELS[role]}>
                <div className="flex flex-wrap gap-3 underline underline-offset-4">
                  <a href={`/app/workspaces/${id}/presence`}>Online presence</a>
                  <a href={`/app/workspaces/${id}/work-status`}>Work status</a>
                </div>
              </Row>
            ))}
            {!teams.length && (
              <p className="px-5 py-4 text-muted-foreground">No Teams on this page.</p>
            )}
          </Panel>
          <Panel title="My feedback" icon="feedback">
            <a
              href="/app/settings/feedback"
              className="w-fit px-5 py-4 underline underline-offset-4"
            >
              View your submissions and their status
            </a>
          </Panel>
        </div>
      </div>
      <WorkspacePageLinks path="/app/settings?tab=data" after={after} nextCursor={nextCursor} />
    </>
  );
}
