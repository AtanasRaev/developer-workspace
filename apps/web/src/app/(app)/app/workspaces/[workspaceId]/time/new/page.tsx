import type { Metadata } from "next";
import { projectChoices } from "@/components/app/project-choices";
import { distinctNames } from "@/components/app/task-directory/choices";
import { isSupportedTimeZone } from "@/components/app/time-entries/local-time";
import { TimeEntryZone } from "@/components/app/time-entries/time-entry-details";
import { TimeEntryForm } from "@/components/app/time-entries/time-entry-form";
import { WorkPageAccess } from "@/components/app/work-history/work-page-access";
import { address, parse, type Params } from "@/components/app/work-history/query";
import { localCalendar } from "@/lib/calendar-range";
import { getDb } from "@/lib/db";
import { requirePageSession } from "@/lib/page-session";
import { getPageMe } from "@/modules/identity/me";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";
import { loadProjectPage } from "../../projects/page-data";

export const metadata: Metadata = { title: "Add time · DevAxis" };

export default async function NewTimeEntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Params>;
}) {
  const principal = await requirePageSession();
  const { workspaceId: requested } = await params;
  const { workspaceId, type, userId } = await loadProjectPage(() =>
    requireWorkspaceOwner(getDb(), principal, requested),
  );
  const [choices, { preferences }, filters] = await loadProjectPage(() =>
    Promise.all([
      projectChoices(principal, workspaceId, "exclude"),
      getPageMe(principal),
      searchParams,
    ]),
  );
  const projects = distinctNames(choices);
  const supported = isSupportedTimeZone(preferences.timezone);
  const timeZone = supported ? preferences.timezone : "UTC";
  const { local } = localCalendar(new Date(), timeZone);
  const controls = parse(filters, local.toPlainDate().toString(), true);
  const selected =
    projects.length === 1 ? projects[0] : projects.find(({ id }) => id === controls.projectId);
  const base = "/app/workspaces/" + workspaceId;
  const time = base + "/time";
  const back = Object.keys(filters).length ? address(time, controls) : time;
  const access = { workspaceId, userId, owner: true, role: "OWNER" as const };
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto grid w-full max-w-3xl min-w-0 gap-5 wrap-anywhere"
    >
      {(!projects.length || !supported) && <WorkPageAccess access={access} />}
      <a href={back} className="w-fit text-sm font-medium text-accent-foreground hover:underline">
        <span aria-hidden="true">← </span>Back to Time
      </a>
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Add time</h1>
        <TimeEntryZone timeZone={timeZone} supported={supported} />
      </header>
      {!projects.length ? (
        <p>
          You need an active project to add time.{" "}
          <a className="underline" href={base + "/projects"}>
            Projects
          </a>
        </p>
      ) : supported ? (
        <TimeEntryForm
          access={access}
          team={type === "TEAM"}
          projects={projects}
          initialProject={selected?.id ?? ""}
          pagePath={time + "/new"}
          timeZone={timeZone}
        />
      ) : null}
    </main>
  );
}
