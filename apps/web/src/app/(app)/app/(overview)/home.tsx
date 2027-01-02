"use client";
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

const panel = "min-w-0 min-h-[18.5rem] rounded-xl border bg-card";
const header =
  "flex flex-wrap items-center justify-between min-h-13 gap-2 border-b px-4 py-2 [&>a]:text-xs";
export function Home({
  workspaceId,
  zone,
  checklist,
}: {
  workspaceId: string;
  zone: string;
  checklist?: Pick<
    ComponentProps<typeof OnboardingChecklist>,
    "evidence" | "restore" | "requested"
  >;
}) {
  const ready = useHydrated();
  const { period, results, refresh, publish, more, picked, choose } = useHome(workspaceId, zone);
  const base = "/app/workspaces/" + workspaceId;
  const [dialog, open] = useState(false);
  const [created, confirm] = useState<Created | "recent">();
  const [savedSession, recordSession] = useState<string>();
  const [confirmedProject, recordProject] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = results.timer?.value;
  const projects = results.projects?.value;
  const work = results.work?.value;
  const month = picked.month || period.from.slice(0, 7);
  const report = picked.month ? results.previous?.value : work;
  const model = report && monthly(report, month);
  const paints = palette(model?.projects, results.saved?.value?.rows);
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
      className="@container grid min-w-0 grid-cols-1 gap-5 [&_.page-context>span]:sr-only [&_.page-head_.page-actions]:contents! [&_.page-head_.page-context]:order-first [&_.page-head_.page-context]:flex-none! [&_.page-head_h1]:max-w-full!"
    >
      <PageHead
        title="Overview"
        actions={
          <>
            <time
              className="-order-1 mr-auto border-l pl-4 text-[13px] text-muted-foreground max-sm:basis-full max-sm:border-none max-sm:pl-0"
              dateTime={period.today}
              suppressHydrationWarning
            >
              {new Date(period.today).toLocaleDateString("en-US", {
                timeZone: "UTC",
                dateStyle: "full",
              })}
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
      <Blocks>
        <div className="grid min-w-0 grid-cols-1 gap-4 xl:@min-[50rem]:grid-cols-[minmax(19rem,1fr)_2fr]">
          <div className="flex min-w-0 flex-col">
            <Patterns paints={paints} />
            {status("timer")}
            {timer && (
              <div
                className="flex-1 [&_[data-timer]>div>fieldset]:basis-full [&_[data-timer]>div>fieldset>label:first-child]:basis-56 [&>[data-timer]]:h-full [&>[data-timer]]:content-start"
                hidden={!!results.timer?.error}
              >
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
                    publish,
                    recordSession,
                    unknown: !!results.projects?.error,
                    loading: !results.projects,
                    reload: () => void refresh(["projects"]),
                    rate:
                      rate && rate.id === timer.projectId
                        ? rate.rate
                          ? rate.rate.amount + " " + rate.rate.currency + " per hour"
                          : "No rate"
                        : "Unknown",
                  }}
                />
              </div>
            )}
            {timer?.projectId && results.rate?.error && status("rate")}
            {projects?.nextCursor && (
              <button className="mt-2 underline" onClick={more}>
                Load more timer projects
              </button>
            )}
          </div>
          <Daily
            paints={paints}
            retry={() => void refresh(["saved"])}
            base={base}
            today={period.today}
            date={picked.day || period.today}
            zone={period.zone}
            choose={(day) => choose("day", day)}
            saved={results.saved?.value}
            history={results.observations?.value}
            workStatus={status("saved")}
            agentStatus={status("observations")}
          />
        </div>
        <section data-slot="card" className="relative min-w-0 py-3" aria-label="Time and earnings">
          <h2 className="sr-only">Time and earnings</h2>
          {results.work && status("work")}
          {results.money && status("money")}
          {(!results.work || !results.money) && (
            <p className="sr-only" role="status">
              Loading figures…
            </p>
          )}
          <Figures
            loadingWork={!results.work}
            loadingMoney={!results.money}
            work={work}
            saved={!picked.day ? results.saved?.value : undefined}
            active={!results.timer?.error && timer?.state === "running"}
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
          status={
            picked.month ? (
              status("previous")
            ) : results.work?.error ? (
              <p>Retry tracked time in Time and earnings.</p>
            ) : !work ? (
              <p>Loading monthly work…</p>
            ) : null
          }
        />
        <div className="grid min-w-0 grid-cols-1 gap-4 @min-[64rem]:grid-cols-[minmax(0,2.18fr)_minmax(0,1fr)]">
          <section data-slot="card" aria-labelledby="recent-projects" className={panel}>
            <header className={header}>
              <h2 id="recent-projects" className="text-sm font-semibold">
                Projects
              </h2>
              {link(base + "/projects", "View all projects")}
            </header>
            {status("projects")}
            {results.details?.error && status("details")}
            {projects && !results.projects?.error && (
              <Projects loading={!results.work} {...{ projects, work, period, details, base }} />
            )}
          </section>
          <section data-slot="card" aria-labelledby="live-agents" className={panel}>
            <header className={header}>
              <h2 id="live-agents" className="text-sm font-semibold">
                AI agents
              </h2>
              {link(base + "/herdr-monitoring", "Open AI agents")}
            </header>
            {status("agents")}
            {agents && <Sessions zone={period.zone} agents={agents} base={base} />}
          </section>
        </div>
      </Blocks>
    </main>
  );
}
