import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Tabs } from "@/components/ui/surfaces";
import { Menu } from "../projects/menus";
import { useHydrated } from "../use-hydrated";
import {
  tabs,
  filters,
  sorts,
  choices,
  address,
  nextAddress,
  type Scope,
  type Controls,
} from "./query";

const icons: Record<Controls["tab"], IconName> = {
  my: "person",
  personal: "folders",
  team: "team",
  all: "tasks",
  archived: "layers",
};
type Props = {
  scope: Scope;
  controls: Controls;
  text: string;
  count?: number;
  create: ReactNode;
  select: (next: Controls) => void;
  search: (text: string) => void;
};
export function Toolbar({ scope, controls: c, text, count, create, select, search }: Props) {
  const ready = useHydrated();
  const allowed = choices(c, scope);
  const fields = (Object.keys(filters) as (keyof typeof filters)[]).filter((key) => allowed[key]);
  const active = fields.filter((key) => c[key]);
  const { tab, team, view, sort } = c;
  function link(next: Controls, selected: boolean, label: ReactNode, className?: string) {
    return (
      <a
        key={address(next)}
        href={nextAddress(
          c,
          next,
          scope,
          new URLSearchParams(ready ? location.search : scope.unchecked),
        )}
        className={className}
        aria-current={selected ? "page" : undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          event.preventDefault();
          select(next);
        }}
      >
        {label}
      </a>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-title font-semibold tracking-tight">Tasks</h1>
        {create}
      </div>
      <Tabs label="Task lists">
        {(Object.keys(tabs) as Controls["tab"][]).map((key) => {
          if (key === "team" && !scope.teams.length) return null;
          const selected = key === tab;
          return (
            <a
              key={key}
              href={address({
                tab: key,
                team: key === "team" ? (team ?? scope.teams[0]?.id) : undefined,
                view,
                sort,
              })}
              aria-current={selected ? "page" : undefined}
              className="flex items-center gap-2"
            >
              <Icon name={icons[key]} />
              {tabs[key]}
              {selected && count !== undefined && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">
                  {count}
                </span>
              )}
            </a>
          );
        })}
      </Tabs>
      {team && (
        <nav aria-label="Teams" className="flex flex-wrap gap-2 text-sm">
          {scope.teams.map((item) => (
            <a
              key={item.id}
              href={address({ tab, team: item.id, view, sort })}
              aria-current={team === item.id ? "page" : undefined}
              className="rounded-lg border px-3 py-1.5 wrap-anywhere hover:bg-muted [&[aria-current]]:bg-accent [&[aria-current]]:text-accent-foreground"
            >
              {item.name}
            </a>
          ))}
        </nav>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-3 text-sm">
        <nav
          aria-label="View"
          className="flex rounded-lg bg-muted p-1 font-medium text-muted-foreground"
        >
          {(["list", "board"] as const).map((mode) =>
            link(
              {
                ...c,
                view: mode,
                ...(mode === "board" && {
                  status: undefined,
                  sort: sort === "status" ? "updated" : sort,
                }),
              },
              view === mode,
              <>
                <Icon name={mode === "list" ? "menu" : "board"} />
                {mode === "list" ? "List" : "Board"}
              </>,
              "flex items-center gap-1.5 rounded-md px-3 py-1.5 hover:text-foreground [&[aria-current]]:bg-card [&[aria-current]]:text-accent-foreground [&[aria-current]]:shadow-sm",
            ),
          )}
        </nav>
        <label className="relative min-w-0 grow basis-60">
          <Icon name="search" className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input
            disabled={!ready}
            type="search"
            autoComplete="off"
            className="pl-9"
            placeholder="Search by title"
            aria-label="Search by title"
            value={text}
            onChange={(event) => search(event.target.value)}
          />
        </label>
        <div className="ml-auto">
          <Menu
            title={"Sort: " + sorts[sort]}
            button={
              <>
                {sorts[sort]}
                <Icon name="down" className="size-3" />
              </>
            }
          >
            {(Object.keys(sorts) as Controls["sort"][])
              .filter((key) => key !== "status" || view === "list")
              .map((key) => link({ ...c, sort: key }, sort === key, sorts[key]))}
          </Menu>
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        {fields.map((key) => (
          <select
            key={key}
            disabled={!ready}
            aria-label={filters[key]}
            value={c[key] ?? ""}
            className="h-9 max-w-full rounded-lg border bg-card px-2 hover:bg-muted"
            onChange={(event) => select({ ...c, [key]: event.target.value || undefined })}
          >
            <option value="">{filters[key]}</option>
            {allowed[key]?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        ))}
        {active.map((key) => (
          <button
            key={key}
            type="button"
            disabled={!ready}
            aria-label={"Remove " + filters[key] + " filter"}
            className="flex max-w-full items-center gap-1 rounded-full bg-accent px-3 py-1.5 wrap-anywhere text-accent-foreground"
            onClick={() => select({ ...c, [key]: undefined })}
          >
            {allowed[key]?.find((item) => item.id === c[key])?.name}
            <Icon name="close" className="size-3.5" />
          </button>
        ))}
        {(!!active.length || text) && (
          <button
            type="button"
            disabled={!ready}
            className="p-1 underline"
            onClick={() => {
              search("");
              select({ tab, team, view, sort });
            }}
          >
            Clear filters
          </button>
        )}
        {(scope.projects === null || scope.members === null) && (
          <p role="alert">
            Some filter choices are unavailable.{" "}
            {/* Reload the current address. The server must validate the omitted IDs again. */}
            <a className="underline" href="">
              Try again
            </a>
          </p>
        )}
      </div>
    </>
  );
}
