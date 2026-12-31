import { useContext, useLayoutEffect, useRef, useState } from "react";
import { AccessDenied } from "@/components/app/workspace-access";
import { Failure, message } from "@/components/app/github/request";
import { hasSettingsBookmark, useProjectGuard, useProjectVisibility } from "../project-guard";
import { month, readers, type Blocks, type Key, type Scope } from "./read";

type Results = { [K in Key]?: { value?: Blocks[K]; error?: string } };
type Selection = Partial<Record<Key, AbortController>>;

export function useOverview(scope: Scope) {
  const { access, project, team } = scope;
  const archived = !!project.archivedAt;
  const deny = useContext(AccessDenied);
  const check = useProjectGuard(access);
  const [results, set] = useState<Results>({});
  const [repository, setRepository] = useState<Blocks["github"]["state"]>();
  const active = useRef<Selection>({});
  const githubStarted = useRef(false);
  const mounted = useRef(false);
  const keys: Key[] = ["project", "tasks", "time"];
  if (!archived) keys.push("timer");
  if (access.owner) keys.push("finances");
  if (team && !archived) keys.push("working");
  if (!team && access.owner) keys.push("agents");

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const controller of Object.values(active.current)) controller.abort();
      active.current = {};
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

  // Reserve a block before the access check. A later retry supersedes even a slow check.
  function reserve(key: Key) {
    active.current[key]?.abort();
    const controller = new AbortController();
    active.current[key] = controller;
    return controller;
  }
  async function load(
    key: Key,
    controller: AbortController,
    accessCheck: Promise<string | null>,
    parent?: AbortSignal,
  ) {
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(20000),
      ...(parent ? [parent] : []),
    ]);
    try {
      const zone = await accessCheck;
      signal.throwIfAborted();
      const value = await readers(scope, signal, deny, month(zone), setRepository)[key]();
      signal.throwIfAborted();
      if (key === "project" && "archivedAt" in value && !!value.archivedAt !== archived) {
        location.reload();
        return;
      }
      set((previous) => ({ ...previous, [key]: { value } }));
    } catch (error) {
      if (!controller.signal.aborted && !parent?.aborted) fail(key, error);
    } finally {
      if (active.current[key] === controller) delete active.current[key];
      controller.abort();
    }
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
