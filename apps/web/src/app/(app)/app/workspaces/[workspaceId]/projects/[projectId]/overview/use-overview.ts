import { useRepositoryChange } from "@/lib/api/connection-status";
import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { AccessDenied } from "@/components/app/workspace-access";
import { Failure, message } from "@/components/app/github/request";
import { hasSettingsBookmark, useProjectGuard, useProjectVisibility } from "../project-guard";
import { month } from "@/components/app/overview/read";
import { useLoader } from "@/components/app/overview/use-loader";
import { readers, type Blocks, type Key, type Scope } from "./read";

export function useOverview(scope: Scope) {
  const { access, project, team } = scope;
  const archived = !!project.archivedAt;
  const deny = useContext(AccessDenied);
  const check = useProjectGuard(access);
  const { results, set, active, mounted, reserve, load: run } = useLoader<Blocks>();
  const [repository, setRepository] = useState<Blocks["github"]["state"]>();

  const githubStarted = useRef(false);

  const accept = useRepositoryChange(project.id, () => {
    if (!githubStarted.current || archived) return false;
    active.current.github?.abort();
    delete active.current.github;
    retry("github");
    return true;
  });

  const keys: Key[] = ["project", "tasks", "time"];
  if (!archived) keys.push("timer");
  if (access.owner) keys.push("finances");
  if (team && !archived) keys.push("working");
  if (!team && access.owner) keys.push("agents");

  useLayoutEffect(() => {
    return () => {
      githubStarted.current = false;
    };
  }, []);

  function fail(key: Key, error: unknown) {
    if (error instanceof Failure && error.denial) {
      deny?.(error.denial);
      return;
    }
    const issue =
      key === "github"
        ? message(error, "GitHub activity is unavailable.")
        : "Could not load this section.";
    set((previous) => ({
      ...previous,
      [key]: {
        error: issue,
        ...(key === "timer" || key === "project" ? { value: previous[key]?.value } : {}),
      },
    }));
  }

  async function load(
    key: Key,
    controller: AbortController,
    accessCheck: Promise<string | null>,
    parent?: AbortSignal,
  ) {
    return run(
      key,
      controller,
      async (signal) => {
        const zone = await accessCheck;
        signal.throwIfAborted();
        return readers(scope, signal, deny, month(zone), (state) => {
          accept(state);
          setRepository(state);
        })[key]();
      },
      (value) => {
        if (key === "project" && "archivedAt" in value && !!value.archivedAt !== archived) {
          changeDocument("reload");
          return;
        }
        set((previous) => ({ ...previous, [key]: { value } }));
      },
      (error) => fail(key, error),
      parent,
    );
  }

  function retry(...selection: Key[]) {
    if (!mounted.current) return;
    if (selection.includes("github")) {
      if (!githubStarted.current || active.current.github) return;
      set((previous) => ({ ...previous, github: undefined }));
    }
    const controllers = selection.map(reserve);
    const signal = AbortSignal.any([controllers[0]!.signal, AbortSignal.timeout(15000)]);
    const accessCheck = check(signal);
    selection.forEach((key, i) => void load(key, controllers[i]!, accessCheck));
  }
  useProjectVisibility(async (signal, returning) => {
    if (!returning && Object.keys(active.current).length) return;
    const accessCheck = check(AbortSignal.any([signal, AbortSignal.timeout(15000)]));
    // A legacy Owner bookmark goes straight to Settings. Do not start the lists on the way.
    if (access.owner && hasSettingsBookmark()) {
      await accessCheck.catch(() => null);
      return;
    }
    const requests = keys.map((key) => load(key, reserve(key), accessCheck, signal));
    // GitHub has its own lifetime. Returning never repeats a paid list request.
    if (!archived && !githubStarted.current) {
      try {
        const zone = await accessCheck;
        signal.throwIfAborted();
        githubStarted.current = true;
        void load("github", reserve("github"), Promise.resolve(zone));
      } catch (error) {
        if (!signal.aborted) {
          githubStarted.current = true;
          fail("github", error);
        }
      }
    }
    await Promise.all(requests);
  }, "overview");
  function refreshTimer() {
    const selection: Key[] = ["timer", "project", "time"];
    if (team) selection.push("working");
    if (access.owner) selection.push("finances");
    set((previous) => ({ ...previous, time: undefined, finances: undefined }));
    retry(...selection);
  }
  return {
    results,
    repository,
    retry,
    refreshTimer,
    checkAccess: async (signal: AbortSignal) => {
      await check(signal);
    },
  };
}
