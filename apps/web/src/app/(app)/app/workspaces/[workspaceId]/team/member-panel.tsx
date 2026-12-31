import { useEffect, useRef, useState, useContext } from "react";
import type { TaskSearch, TeamOverviewItem } from "@devws/contracts";
import { directoryReader } from "@/components/app/directory-read";
import { AccessDenied } from "@/components/app/workspace-access";
import { SidePanel } from "@/components/ui/surfaces";
import { Button } from "@/components/ui/button";
import { Status } from "@/components/app/task-directory/results";
import { address } from "@/components/app/task-directory/query";
import { taskPath } from "@/components/app/task-directory/change";
import { ProjectMark } from "@/components/ui/project-mark";
import { Membership } from "./membership";
import { Details, Person } from "./overview";

export function MemberPanel({
  owner,
  userId,
  reload,
  workspaceId,
  member,
  label,
  projectName,
  failed,
  close,
}: {
  owner: boolean;
  userId: string;
  reload: () => void;
  workspaceId: string;
  member: TeamOverviewItem;
  label?: string;
  projectName?: string;
  failed: boolean;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const deny = useContext(AccessDenied);
  const [tasks, setTasks] = useState<TaskSearch["items"] | null>();
  const assignee = member.userId;
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    let pending: AbortController | undefined;
    async function read() {
      pending?.abort();
      if (document.visibilityState !== "visible") return;
      const controller = new AbortController();
      pending = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
      try {
        const response = await directoryReader(signal, deny)("/api/v1/tasks/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId, assignee, sort: "status", limit: 50 }),
        });
        const { data }: { data: TaskSearch } = await response.json();
        signal.throwIfAborted();
        setTasks(data.items);
      } catch {
        if (!controller.signal.aborted) setTasks(null);
      }
    }
    void read();
    document.addEventListener("visibilitychange", read);
    return () => {
      pending?.abort();
      document.removeEventListener("visibilitychange", read);
    };
  }, [workspaceId, assignee, deny]);
  return (
    <SidePanel
      side="right"
      className="w-[30rem] bg-card p-5 text-sm wrap-anywhere"
      ref={ref}
      aria-labelledby="details-title"
      onClose={close}
    >
      <div className="mb-6 flex items-center justify-between">
        <h2 className="text-lg font-semibold" id="details-title">
          Member details
        </h2>
        <Button variant="outline" onClick={() => ref.current?.close()}>
          Close
        </Button>
      </div>
      <div className="text-base font-semibold">
        <Person member={member} label={label} />
      </div>
      {owner && member.role === "MEMBER" && (
        <div className="mt-4">
          <Membership
            workspaceId={workspaceId}
            userId={userId}
            memberId={member.userId}
            reload={reload}
          />
        </div>
      )}
      <h3 className="mt-6 font-semibold">Shared status</h3>
      {failed && <p role="alert">Live status is unavailable.</p>}
      <Details member={member} projectName={projectName} />
      <h3 className="mt-6 font-semibold">Assigned tasks</h3>
      <p className="mt-1 mb-4 text-muted-foreground">
        Assignments reflect the task list. They do not show what someone is working on now.
      </p>
      {tasks === undefined ? (
        <p>Loading tasks…</p>
      ) : tasks === null ? (
        <p role="alert">Assigned tasks are unavailable.</p>
      ) : tasks.length ? (
        <ul className="divide-y">
          {tasks.map((task) => (
            <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="grid min-w-0 flex-1 basis-40 gap-1">
                <a
                  className="font-semibold underline"
                  href={"/app" + taskPath(workspaceId, task.project.id) + "/" + task.id}
                >
                  {task.title}
                </a>
                <ProjectMark {...task.project} />
              </div>
              <Status value={task.status} />
            </li>
          ))}
        </ul>
      ) : (
        <p>No assigned tasks.</p>
      )}
      <a
        className="mt-4 inline-block underline"
        href={address({
          tab: "team",
          team: workspaceId,
          assignee: member.isYou ? "me" : assignee,
          sort: "status",
          view: "list",
        })}
      >
        View all assigned tasks
      </a>
    </SidePanel>
  );
}
