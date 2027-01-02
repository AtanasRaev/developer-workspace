"use client";
import { money as amount, shortDay } from "@/lib/display";
import { CardHeader } from "./card-header";
import { Icon } from "@/components/ui/icon";
import { PageHead } from "@/components/app/shell/page-head";

import { useRef, useState, type ComponentProps } from "react";
import { OnboardingChecklist } from "@/components/app/onboarding-checklist";
import { Blocks, link } from "@/components/app/overview/blocks";
import { Button, buttonVariants } from "@/components/ui/button";
import { ProjectDialog, type Created } from "@/components/app/projects/project-dialog";
import { useHydrated } from "@/components/app/use-hydrated";
import { TimeTimer } from "@/components/app/work-history/time-timer";
import { historyLabels } from "@/components/app/herdr-labels";
import { monthly } from "./activity-data";
import { palette, Patterns } from "./project-paint";
import { Daily } from "./daily";
import { Monthly } from "./monthly";
import { useHome } from "./use-home";
import { Figures } from "./figures";
import { Projects, Sessions } from "./panels";
import { available, type Data } from "./read";

function focusMessage(node: HTMLParagraphElement | null) {
  node?.focus();
}

const panel = "min-w-0 min-h-[17.25rem] rounded-xl border bg-card [&>header]:border-b";
export function Home({
  initialNow,
  workspaceId,
  zone,
  checklist,
}: {
  initialNow: string;
  workspaceId: string;
  zone: string;
  checklist?: Pick<
    ComponentProps<typeof OnboardingChecklist>,
    "evidence" | "restore" | "requested"
  >;
}) {
  const ready = useHydrated();
  const {
    period,
    now,
    readClock,
    github,
    openPRs,
    results,
    timerPending,
    refresh,
    publish,
    more,
    picked,
    choose,
  } = useHome(workspaceId, zone, initialNow);
  const base = "/app/workspaces/" + workspaceId;
  const [dialog, open] = useState(false);
  const [created, confirm] = useState<Created | "recent">();
  const [savedSession, recordSession] = useState<string>();
  const [confirmedProject, recordProject] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const dayKey = picked.day ? "saved" : "today";
  const history = results[dayKey]?.value;
  const saved = history && "rows" in history ? history : undefined;
  const timer = results.timer?.value;
  const running =
    !timerPending && !unconfirmed && !results.timer?.error && timer?.state === "running"
      ? timer
      : undefined;
  const projects = results.projects?.value;
  const work = results.work?.value;
  const month = picked.month || period.from.slice(0, 7);
  const report = picked.month ? results.previous?.value : work;
  const model = report && monthly(report, month);
  const paints = palette(model?.projects, saved?.rows, running);
  const money = results.money?.value;
  const agents = results.agents?.value;
  const details = results.details?.value;
  const choices = available(projects, details);
  const labels = historyLabels(choices);
  const rate = results.rate?.value;
  function status(key: keyof Data) {
    const result = results[key];
    if (!result)
      return (
        <p className="px-5 py-3 text-muted-foreground">
          Loading{" "}
          {(
            {
              money: "earnings",
              today: "saved work",
              saved: "saved work",
              observations: "agent history",
              previous: "monthly work",
            } as Partial<Record<keyof Data, string>>
          )[key] ?? key}
          …
        </p>
      );
    if (result.error)
      return (
        <p className="px-5 py-3">
          {result.error}{" "}
          <button type="button" className="underline" onClick={() => void refresh([key])}>
            Try again
          </button>
        </p>
      );
  }
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="@container grid min-w-0 grid-cols-1 gap-5 [&_.page-context>span]:sr-only min-[700px]:max-[800px]:[&_.page-head]:gap-x-2 max-[700px]:[&_.page-head_.connection-status]:ml-auto [&_.page-head_.page-actions]:contents! [&_.page-head_.page-context]:order-first [&_.page-head_.page-context]:flex-none! [&_.page-head_h1]:max-w-full!"
    >
      <PageHead
        title="Overview"
        actions={
          <>
            <time
              className="-order-1 mr-auto border-l pl-4 text-[13px] text-muted-foreground max-[700px]:order-none max-[700px]:basis-full max-[700px]:border-none max-[700px]:pl-0 min-[700px]:max-[800px]:pl-2 min-[700px]:max-[800px]:text-xs"
              dateTime={period.today}
            >
              {shortDay(period.today, period.today, true)}
            </time>
            <a
              href={base + "/time/new"}
              className={buttonVariants({
                variant: "outline",
                className: "rounded-md! border-border! bg-muted! text-[13px]! hover:bg-accent!",
              })}
            >
              <Icon name="time" className="size-4" />
              Log time
            </a>
            <Button
              variant="outline"
              className="rounded-md border-border bg-muted text-[13px] hover:bg-accent"
              ref={trigger}
              disabled={!ready}
              onClick={() => {
                confirm(undefined);
                open(true);
              }}
            >
              <Icon name="plus" className="size-4" />
              New project
            </Button>
          </>
        }
      />
      {checklist && (
        <OnboardingChecklist
          {...checklist}
          projectId={confirmedProject ?? projects?.items[0]?.id}
          webSessionProjectId={savedSession}
        />
      )}
      {dialog && (
        <ProjectDialog
          team={false}
          path={base + "/projects"}
          action={{ kind: "create" }}
          close={(mode) => {
            open(false);
            if (mode === "recent") confirm(mode);
            else trigger.current?.focus();
            if (mode !== "cancel") void refresh(["projects"]);
            if (typeof mode === "object") {
              recordProject(mode.id);
              confirm(mode);
            }
          }}
        />
      )}
      {created === "recent" ? (
        <p tabIndex={-1} ref={focusMessage} className="text-sm">
          We could not confirm that the project was created. If it was saved, it is first in{" "}
          <a className="underline" href={base + "/projects"}>
            Projects
          </a>
          .
        </p>
      ) : (
        created && (
          <p role="status" className="text-sm wrap-anywhere">
            {created.message}{" "}
            <a
              className="line-clamp-2 underline"
              title={created.name}
              href={base + "/projects/" + created.id}
            >
              {created.name}
            </a>
          </p>
        )
      )}
      <Blocks timerPending={timerPending}>
        <div className="grid min-w-0 grid-cols-1 rounded-xl border bg-card @min-[52rem]:grid-cols-[clamp(16.6875rem,18.3vw,22.1875rem)_minmax(0,1fr)]">
          <div className="flex min-h-[15.75rem] min-w-0 flex-col rounded-t-xl border-b bg-primary/4 @min-[52rem]:rounded-l-xl @min-[52rem]:rounded-tr-none @min-[52rem]:border-r @min-[52rem]:border-b-0">
            <Patterns paints={paints} />
            {status("timer")}
            {timer && (
              <div className="grow [&>[data-timer]]:h-full" hidden={!!results.timer?.error}>
                <TimeTimer
                  workspaceId={workspaceId}
                  userId={document.getElementById("page-account")!.dataset.userId!}
                  role="OWNER"
                  owner
                  team={false}
                  projects={choices.map((p) => ({
                    ...p,
                    projectName: p.name,
                    name: labels.get(p.id)!,
                  }))}
                  initial={timer}
                  home={{
                    readClock,
                    publish,
                    setUnconfirmed,
                    more: projects?.nextCursor ? more : undefined,
                    failed: !!results.timer?.error,
                    rateLabel:
                      rate?.id === timer.projectId && rate.rate
                        ? amount(rate.rate.amount, rate.rate.currency) + "/h"
                        : undefined,
                    zone: period.zone,
                    recordSession,
                    unknown: !!results.projects?.error,
                    loading: !results.projects,
                    reload: () => void refresh(["projects"]),
                    rate:
                      rate && rate.id === timer.projectId
                        ? rate.rate
                          ? amount(rate.rate.amount, rate.rate.currency, "exact") + " per hour"
                          : "No rate"
                        : "Unknown",
                  }}
                />
              </div>
            )}
            {timer?.projectId && results.rate?.error && status("rate")}
          </div>
          <Daily
            loading={!results[dayKey] || !results.observations || !github}
            github={github}
            choices={choices}
            retryGitHub={() => void refresh(["github"])}
            stamp={now}
            paints={paints}
            retry={() => void refresh([dayKey])}
            base={base}
            today={period.today}
            date={picked.day || period.today}
            zone={period.zone}
            choose={(day) => choose("day", day)}
            saved={saved}
            running={running}
            history={results.observations?.value}
            agents={agents}
            workStatus={status(dayKey)}
            agentStatus={status("observations")}
          />
        </div>
        <section
          data-slot="card"
          className="relative min-w-0 pt-3 @min-[64rem]:pt-1"
          aria-label="Time and earnings"
        >
          <h2 className="sr-only">Time and earnings</h2>

          {(!results.work || !results.money) && (
            <p className="sr-only" role="status">
              Loading figures…
            </p>
          )}
          {picked.day && results.today?.error && status("today")}
          <Figures
            retryMoney={() => void refresh(["money"])}
            retryWork={() => void refresh(["work"])}
            loadingWork={!results.work}
            loadingMoney={!results.money}
            work={work}
            saved={results.today?.value}
            active={!!running}
            money={money}
            period={period}
            base={base}
          />
        </section>
        <Monthly
          value={month}
          select={(date) => choose("day", date)}
          today={period.today}
          paints={paints}
          max={period.from.slice(0, 7)}
          choose={(value) => choose("month", value)}
          model={model}
          retry={() => void refresh([picked.month ? "previous" : "work"])}
          error={results[picked.month ? "previous" : "work"]?.error}
        />
        <div className="grid min-w-0 grid-cols-1 gap-4 @min-[64rem]:-mb-3 @min-[64rem]:grid-cols-[minmax(0,2.18fr)_minmax(0,1fr)]">
          <section data-slot="card" aria-labelledby="recent-projects" className={panel}>
            <CardHeader id="recent-projects" title="Projects">
              {link(base + "/projects", "View all projects")}
            </CardHeader>
            {status("projects")}
            {results.details?.error && status("details")}
            {projects && !results.projects?.error && (
              <Projects
                loading={!results.work}
                {...{ projects, work, period, details, base, running, github: openPRs }}
              />
            )}
          </section>
          <section data-slot="card" aria-labelledby="live-agents" className={panel}>
            <CardHeader id="live-agents" title="AI agents">
              {link(base + "/herdr-monitoring", "Open AI agents")}
            </CardHeader>
            {status("agents")}
            {agents && (
              <Sessions
                now={new Date(now).toISOString()}
                zone={period.zone}
                agents={agents}
                base={base}
              />
            )}
          </section>
        </div>
      </Blocks>
    </main>
  );
}
