import type { ProjectListItem } from "@devws/contracts";
import { Temporal } from "@js-temporal/polyfill";
import { PAGE_READY } from "@/components/app/session-keep-alive";
import { serverClock } from "./clock";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { DirectoryError } from "@/components/app/directory-read";
import { AccessDenied } from "@/components/app/workspace-access";
import { useLoader } from "@/components/app/overview/use-loader";
import { useProjectVisibility } from "@/components/app/overview/visibility";
import { month, dataReader } from "@/components/app/overview/read";
import { sameDetails } from "@/components/app/time-entries/use-timer";
import { returnCheck, withReturnCheck } from "@/lib/api/client";
import { readers, recent, type Data } from "./read";
import { activityMinimum } from "./activity-data";

type Key = keyof Data;
const primary: Key[] = ["timer", "projects", "agents", "work", "money", "today"];

export function useHome(workspaceId: string, zone: string, initialNow: string) {
  const api = "/api/v1/workspaces/" + workspaceId;
  const deny = useContext(AccessDenied);
  const { results, set, reserve, active, load, mounted } = useLoader<Data>();
  const [timerPending, setTimerPending] = useState(false);
  const [initialClock] = useState(() => serverClock(initialNow));
  const clock = useRef(initialClock);
  const lastResponseTime = useRef(-Infinity);
  const [now, setNow] = useState(() => Date.parse(initialNow));
  const [period, display] = useState(() => month(zone, Temporal.Instant.from(initialNow)));
  const current = useRef(period);
  const selection = useRef({ day: "", month: "" });
  const [picked, show] = useState({ day: "", month: "" });
  function choose(unit: "day" | "month", value: string) {
    const limit = unit === "day" ? current.current.today : current.current.from.slice(0, 7);
    if (
      value < activityMinimum[unit] ||
      value > limit ||
      value === (selection.current[unit] || limit)
    )
      return;
    selection.current = { ...selection.current, [unit]: value === limit ? "" : value };
    show(selection.current);
    const keys: Key[] = unit === "day" ? ["saved", "observations"] : ["previous"];
    clear(keys);
    if (unit === "day" && value === limit) {
      clear(["today"]);
      void refresh();
    } else if (value !== limit) void refresh(keys);
  }
  function clear(keys: Key[]) {
    for (const key of keys) {
      active.current[key]?.abort();
      delete values.current[key];
    }
    set((prev) => {
      const next = { ...prev };
      for (const key of keys) delete next[key];
      return next;
    });
  }
  const values = useRef<Partial<Data>>({});
  const pages = useRef(1);
  const githubDay = useRef("");
  const githubZone = useRef(zone);
  const repositories = useRef(new Map<string, ProjectListItem["repository"]>());
  const complete = useRef(new Map<string, Data["github"]>());
  const retryAt = useRef(0);
  const [waiting, wait] = useState(false);
  const [latest, remember] = useState<{ value?: Data["github"] }>();
  const lastCheck = useRef<Promise<Response> | undefined>(undefined);

  function store<K extends Key>(key: K, value: Data[K]) {
    values.current[key] = value;
    set((previous) => ({ ...previous, [key]: { value } }));
  }

  function run<K extends Key>(
    key: K,
    read: (source: ReturnType<typeof readers>) => Promise<Data[K]>,
    done?: (value: Data[K]) => void,
    handleError?: (error: unknown) => boolean,
  ) {
    const target = current.current;
    const check = returnCheck();
    const controller = reserve(key);
    if (key === "timer") setTimerPending(true);
    return load(
      key,
      controller,
      async (signal) => {
        if (check) {
          const response = await check;
          signal.throwIfAborted();
          if (response.status === 401) deny?.("You are signed out. Sign in again.");
          if (!response.ok) throw new Error();
        }
        signal.throwIfAborted();
        return read(readers(api, target, dataReader(signal, deny)));
      },
      (value) => {
        if (done) done(value);
        else store(key, value);
      },
      (error) => {
        if (handleError?.(error)) return;
        if (key !== "timer" && key !== "projects") delete values.current[key];
        set((prev) => ({
          ...prev,
          [key]: {
            value: key === "timer" || key === "projects" ? prev[key]?.value : undefined,
            error:
              "Could not load " +
              {
                github: "GitHub activity",
                today: "saved work",
                saved: "saved work",
                observations: "agent history",
                previous: "monthly work",
                timer: "the timer",
                projects: "projects",
                work: "tracked time",
                money: "earnings",
                agents: "AI agents",
                details: "project details",
                rate: "the rate",
              }[key] +
              ".",
          },
        }));
      },
    ).finally(() => {
      if (key === "timer" && mounted.current && !active.current.timer) setTimerPending(false);
    });
  }

  function rate() {
    const id = values.current.timer?.projectId;
    active.current.rate?.abort();
    if (id) return run("rate", (source) => source.rate(id));
    set((prev) => ({ ...prev, rate: undefined }));
  }
  function periodAt(time: number, timeZone = current.current.zone) {
    return month(timeZone, Temporal.Instant.fromEpochMilliseconds(time));
  }
  function advance() {
    if (!mounted.current) return;
    const time = clock.current();
    setNow(time);
    const next = periodAt(time);
    if (next.today !== current.current.today) void refresh([], next);
  }
  function synchronize(value: string) {
    const time = Date.parse(value);
    if (time <= lastResponseTime.current) return;
    lastResponseTime.current = time;
    clock.current = serverClock(value);
    advance();
  }
  const tick = useEffectEvent(advance);
  const state = results.timer?.value?.state;
  useEffect(() => {
    const interval = setInterval(tick, state === "running" ? 10000 : 30000);
    const midnight = Temporal.PlainDate.from(period.today)
      .add({ days: 1 })
      .toZonedDateTime(period.zone);
    const boundary = setTimeout(tick, Math.max(0, midnight.epochMilliseconds - clock.current()));
    return () => {
      clearInterval(interval);
      clearTimeout(boundary);
    };
  }, [period, state, results.timer?.value, results.agents?.value]);

  // A cancelled reload can resume this document after the account check.
  // Count the time away, but hide the interval until the timer is confirmed.
  const resume = useEffectEvent(() => {
    setNow(clock.current());
    void refresh();
  });
  useEffect(() => {
    const hide = () => setTimerPending(true);
    window.addEventListener("pagehide", hide);
    window.addEventListener(PAGE_READY, resume);
    return () => {
      window.removeEventListener("pagehide", hide);
      window.removeEventListener(PAGE_READY, resume);
    };
  }, []);

  function publish(snapshot: Data["timer"]) {
    if (!mounted.current) return;
    const before = values.current.timer;
    if (
      before &&
      (before.revision > snapshot.revision ||
        (before.revision === snapshot.revision &&
          Date.parse(before.serverNow) > Date.parse(snapshot.serverNow)))
    )
      return;
    const changed =
      before && (before.revision !== snapshot.revision || !sameDetails(before, snapshot));

    active.current.timer?.abort();
    store("timer", snapshot);
    synchronize(snapshot.serverNow);
    if (changed) {
      // Discard all reads that may have sampled the other side of a stop.
      set((prev) => ({ ...prev, work: undefined, money: undefined, rate: undefined }));
      delete values.current.work;
      active.current.rate?.abort();
      const keys: Key[] = ["timer", "work", "money"];
      if (snapshot.state === "idle" || snapshot.revision > before.revision + 1) {
        clear(["today"]);
        keys.push("today");
      }
      void refresh(keys);
    } else void rate();
  }

  // Home remounts for a different account or workspace. Search can omit a
  // project or return it on a later page. Only compare two known connections.
  function selectGitHub(retry = false, projects?: Data["projects"]) {
    const { today, zone } = current.current;
    const day = selection.current.day || today;
    let connectionChanged = false;
    for (const { id, repository } of projects?.items ?? []) {
      const previous = repositories.current.get(id);
      // null means unlinked. undefined means this is the first result for the project.
      if (
        previous !== undefined &&
        (previous?.name !== repository?.name || previous?.status !== repository?.status)
      )
        connectionChanged = true;
      repositories.current.set(id, repository);
    }
    const changedKey = githubZone.current !== zone || connectionChanged;
    const changed = changedKey || githubDay.current !== day;
    if (!changed && !retry) return;
    if (changedKey) {
      githubZone.current = zone;
      complete.current.clear();
      // Even a disconnected row must lose its last count before the next read.
      remember(connectionChanged ? {} : undefined);
    }
    githubDay.current = day;
    active.current.github?.abort();
    if (changed || !values.current.github) clear(["github"]);
    const cached = !retry && complete.current.get(day);
    if (cached) {
      wait(false);
      store("github", cached);
      return;
    }
    const check = returnCheck();
    function receive(value: Data["github"]) {
      wait(false);
      remember({ value });
      const denied = new Set(
        value.projects
          .filter((p) => p.status === "needs_attention" || p.status === "no_permission")
          .map((p) => p.projectId),
      );
      if (denied.size) {
        for (const [date, saved] of complete.current) {
          if (saved.projects.some((p) => denied.has(p.projectId))) complete.current.delete(date);
        }
      }
      if (
        day < periodAt(clock.current()).today &&
        value.projects.every((p) => p.status === "read" && !p.incomplete.length)
      )
        complete.current.set(day, value);
      store("github", value);
    }
    function schedule(delay: number, automatic: boolean) {
      // The loader aborts this reservation on pagehide, unmount or a new selection.
      const controller = reserve("github");
      const timeout = window.setTimeout(() => {
        retryAt.current = 0;
        withReturnCheck(returnCheck() ?? check, () => {
          void run("github", (source) => source.github(day), receive, failed);
        });
      }, delay);
      controller.signal.addEventListener("abort", () => window.clearTimeout(timeout), {
        once: true,
      });
      function failed(error: unknown) {
        if (!automatic && error instanceof DirectoryError && error.status === 429) {
          const now = clock.current();
          const untilNextMinute = 60000 - (now % 60000) + 100;
          retryAt.current = now + untilNextMinute;
          wait(true);
          schedule(untilNextMinute, true);
          return true;
        }
        wait(false);
        return false;
      }
    }
    const remaining = retryAt.current - clock.current();
    wait(remaining > 0);
    schedule(Math.max(changed ? 500 : 0, remaining), remaining > 0);
  }

  function details() {
    const { work, projects } = values.current;
    if (!work || !projects) return;
    const ids = recent(work, current.current)
      .filter((row) => !row.archived)
      .slice(0, 5)
      .filter((row) => !projects.items.some((p) => p.id === row.id))
      .map((row) => row.id);
    if (active.current.details && !active.current.details.signal.aborted) return;
    if (ids.length) return run("details", (source) => source.details(ids));
    store("details", []);
  }
  async function refresh(keys = primary, next = periodAt(clock.current()), retry = false) {
    if (!mounted.current) return;
    const changedZone = next.zone !== current.current.zone;
    if (next.today !== current.current.today || changedZone) {
      current.current = next;
      display(next);
      let { day, month } = selection.current;
      if (day >= next.today) day = "";
      if (month >= next.from.slice(0, 7)) month = "";
      selection.current = { day, month };
      show(selection.current);
      const dated: Key[] = ["work", "money", "today"];
      if (!day || changedZone) dated.push("observations");
      if (day && changedZone) dated.push("saved");
      if (month && changedZone) dated.push("previous");
      clear([...dated, "details"]);
      keys = [...new Set([...keys, ...dated])];
    } else if (keys === primary && !selection.current.day) keys = [...keys, "observations"];
    const day = selection.current.day || next.today;
    const selectedMonth = selection.current.month;
    if (githubDay.current || !keys.includes("projects")) selectGitHub(keys.includes("github"));
    if (keys.includes("work") || keys.includes("projects")) active.current.details?.abort();
    // With an active timer, keep the last pair until we know if a stop
    // invalidated this sample. The initial reads can render independently.
    const activeTimer = values.current.timer?.projectId;
    const timer =
      keys.includes("timer") || (activeTimer && (keys.includes("work") || keys.includes("money")))
        ? run("timer", (source) => source.timer(), publish)
        : undefined;
    await Promise.all(
      keys.map(async (key) => {
        switch (key) {
          case "work":
          case "money":
            await run(
              key,
              async (source) => {
                const value = await source[key]();
                if (activeTimer) await timer;
                if (value.timeZone !== next.zone && retry) throw new Error();
                return value;
              },
              (value) => {
                if (value.timeZone !== next.zone) {
                  void refresh(["work", "money"], periodAt(clock.current(), value.timeZone), true);
                } else store(key, value);
              },
            );
            break;
          case "projects":
            await run(
              "projects",
              async (source) => {
                const page = await source.projects();
                for (let i = 1; i < pages.current && page.nextCursor; i++) {
                  const more = await source.projects(page.nextCursor);
                  const ids = new Set(page.items.map((p) => p.id));
                  page.items.push(...more.items.filter((p) => !ids.has(p.id)));
                  page.nextCursor = more.nextCursor;
                }
                return page;
              },
              (page) => {
                store("projects", page);
                selectGitHub(false, page);
              },
              () => {
                selectGitHub();
                return false;
              },
            );
            break;
          case "saved":
            if (selection.current.day) return run("saved", (source) => source.saved(day));
            return;
          case "today":
            return run("today", async (source) => {
              const result = selection.current.day
                ? await source.totals()
                : await source.saved(next.today);
              if (activeTimer) await timer;
              return result;
            });
          case "observations":
            return run("observations", (source) => source.observations(day));
          case "previous":
            if (selectedMonth) return run("previous", (source) => source.previous(selectedMonth));
            return;
          case "github":
            return;
          case "timer":
            return timer;
          case "agents":
            return run(
              "agents",
              (source) => source.agents(),
              (value) => {
                store("agents", value);
                if (Number.isFinite(Date.parse(value.checkedAt))) synchronize(value.checkedAt);
              },
            );
          case "details":
            return details();
          case "rate":
            return rate();
        }
        if (
          key !== "money" &&
          mounted.current &&
          !active.current.projects &&
          !active.current.work &&
          current.current.today === next.today &&
          current.current.zone === next.zone
        )
          return details();
      }),
    );
  }
  useProjectVisibility(async () => {
    const check = returnCheck();
    if (check && lastCheck.current === check) return;
    lastCheck.current = check;
    await refresh();
  }, "overview");
  return {
    period,
    now,
    readClock: () => clock.current(),
    picked,
    choose,
    results,
    github: waiting ? { value: results.github?.value, waiting: true } : results.github,
    openPRs: latest ?? results.github,
    timerPending,
    refresh,
    publish,
    more: () => {
      pages.current++;
      void refresh(["projects"]);
    },
  };
}
