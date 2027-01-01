import { apiFetch } from "@/lib/api/client";
import { useContext, useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import type { TeamOverviewItem as Member, Pagination } from "@devws/contracts";
import { AccessDenied, useWorkspaceDenial } from "@/components/app/workspace-access";
import { Avatar, Badge } from "@/components/ui/surfaces";
import { ProjectMark } from "@/components/ui/project-mark";
import { WORKSPACE_ROLE_LABELS } from "@/components/app/workspace-role-labels";

type Snapshot = {
  data: Member[];
  pagination: Pagination;
  role: Member["role"];
  owner: boolean;
  live: boolean;
};
const ranges = {
  last_hour: "Within the last hour",
  last_24_hours: "Within the last 24 hours",
  last_7_days: "Within the last 7 days",
  older: "More than 7 days ago",
};

export function useOverview(
  workspaceId: string,
  userId: string,
  cursor: string | null,
  ownOnly = false,
  pageOwner?: boolean,
) {
  const router = useRouter();
  const denied = useWorkspaceDenial();
  const deny = useContext(AccessDenied);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [failed, setFailed] = useState(false);
  const refresh = useRef<() => void>(null);
  useEffect(() => {
    let request: AbortController | undefined;
    let expiry: number | undefined;
    let viewer: Member | undefined;
    let viewerCursor: string | null = null;
    const base = "/api/v1/workspaces/" + workspaceId;
    function clear() {
      window.clearTimeout(expiry);
      setSnapshot(
        (previous) =>
          previous && {
            ...previous,
            live: false,
            data: previous.data.map((member) => ({
              ...member,
              online: null,
              workStatus: null,
              project: null,
              lastActive: null,
            })),
          },
      );
    }
    async function load() {
      if (document.visibilityState !== "visible" || request) return;
      const controller = new AbortController();
      request = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3900)]);
      const started = performance.now();
      async function read(after: string | null): Promise<Pick<Snapshot, "data" | "pagination">> {
        const query = new URLSearchParams({ limit: "100" });
        if (after) query.set("cursor", after);
        const response = await apiFetch(base + "/team-overview?" + query, {
          signal,
          cache: "no-store",
          referrerPolicy: "no-referrer",
        });
        if (!response.ok) {
          if (await denied(response, signal)) throw new Error("Access denied");
          if (response.status === 400 && !signal.aborted) {
            if (cursor && after === cursor) setSnapshot(undefined);
            viewerCursor = null;
          }
          throw new Error("Read failed");
        }
        return response.json();
      }
      try {
        // Use only overview reads. Polling the account or workspace extends the session.
        // Remember the viewer's page, but search again after a move or a rename.
        const page = ownOnly ? undefined : await read(cursor);
        let after = cursor;
        let mine = page?.data.find((item) => item.isYou);
        if (!mine && viewerCursor && viewerCursor !== cursor) {
          after = viewerCursor;
          mine = (await read(after)).data.find((item) => item.isYou);
        }
        if (!mine) {
          after = null;
          do {
            if (signal.aborted) throw new Error("Expired");
            const part: Pick<Snapshot, "data" | "pagination"> =
              page && after === cursor ? page : await read(after);
            mine = part.data.find((item) => item.isYou);
            if (mine) break;
            after = part.pagination.nextCursor;
          } while (after);
        }
        if (signal.aborted || !mine) throw new Error("Member missing");
        if (mine.userId !== userId) {
          deny?.("Checking access…");
          return;
        }
        viewerCursor = after;
        const owner = mine.role === "OWNER";
        const remaining = 5000 - (performance.now() - started);
        if (signal.aborted || remaining <= 0) throw new Error("Expired");
        window.clearTimeout(expiry);
        setSnapshot({
          data: page?.data ?? [mine],
          pagination: page?.pagination ?? { nextCursor: null },
          owner,
          role: mine.role,
          live: true,
        });
        setFailed(false);
        // Refresh the server-rendered sidebar when the viewer's role or name changes.
        if (
          viewer
            ? viewer.role !== mine.role || viewer.name !== mine.name
            : pageOwner !== undefined && owner !== pageOwner
        )
          router.refresh();
        viewer = mine;
        expiry = window.setTimeout(() => {
          clear();
          setFailed(true);
        }, remaining);
      } catch {
        if (!controller.signal.aborted) {
          clear();
          setFailed(true);
        }
      } finally {
        if (request === controller) request = undefined;
      }
    }
    function visibility() {
      if (document.visibilityState === "visible") void load();
      else {
        request?.abort();
        request = undefined;
        clear();
      }
    }
    refresh.current = () => {
      request?.abort();
      request = undefined;
      void load();
    };
    void load();
    const interval = window.setInterval(load, 4000);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      refresh.current = null;
      request?.abort();
      window.clearInterval(interval);
      window.clearTimeout(expiry);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [workspaceId, userId, cursor, ownOnly, pageOwner, denied, deny, router]);
  return { snapshot, failed, reload: () => refresh.current?.() };
}

export const columns = [
  "Member",
  "Role",
  "Online presence",
  "Work status",
  "Active project",
  "Last active",
];
export function fields(member: Member, projectName?: string) {
  const { online, workStatus, project, lastActive, role } = member;
  return [
    WORKSPACE_ROLE_LABELS[role],
    online ? (
      <span key="online" className="inline-flex items-center gap-2">
        <span className="size-2 rounded-full bg-success" />
        Online
      </span>
    ) : (
      "—"
    ),
    workStatus ? <Badge key="work">{workStatus}</Badge> : "—",
    project ? (
      <span className="flex justify-end" key="project">
        <ProjectMark {...project} name={projectName ?? project.name} />
      </span>
    ) : (
      "—"
    ),
    lastActive ? ranges[lastActive] : "—",
  ];
}
export function Person({ member, label }: { member: Member; label?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2 text-left">
      <Avatar name={member.name} />
      <span className="min-w-0 wrap-anywhere">
        {label ?? member.name}
        {member.isYou && <small className="block text-muted-foreground">You</small>}
      </span>
    </span>
  );
}
export function Details({ member, projectName }: { member: Member; projectName?: string }) {
  return (
    <dl className="grid divide-y">
      {fields(member, projectName).map((value, index) => (
        <div key={columns[index + 1]} className="grid grid-cols-2 items-center gap-3 py-3">
          <dt className="text-muted-foreground">{columns[index + 1]}</dt>
          <dd className="min-w-0 text-right">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
