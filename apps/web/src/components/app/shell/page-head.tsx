"use client";

import { lazy, Suspense, createContext, useContext, type ReactNode, type Ref } from "react";
import { Icon, type IconName } from "@/components/ui/icon";
import { ConnectionLabel } from "./connection-label";
import { SignedIn } from "../session-keep-alive";

import { useHydrated } from "../use-hydrated";
const Connections = lazy(() => import("./connections"));
type Scope = { id: string; name: string; team: boolean };
export const FrameScope = createContext<Scope | null>(null);

type Props = {
  title: ReactNode;
  across?: boolean;
  parent?: { href: string; label: string; accessible?: string; icon: IconName };
  headingRef?: Ref<HTMLHeadingElement>;
  actions?: ReactNode;
  simple?: boolean;
  formatChecked?: (time: string) => string;
};

export function PageHead({
  title,
  across,
  parent,
  headingRef,
  actions,
  simple,
  formatChecked,
}: Props) {
  const workspace = useContext(FrameScope);
  const ready = useHydrated();
  const showHerdr = across || !workspace?.team;
  const label = across ? "Across workspaces" : workspace?.name;
  return (
    <header className="page-head">
      <div className="page-context flex min-w-0 flex-1 items-center gap-4 max-lg:gap-y-1 max-lg:has-[a]:flex-wrap">
        {parent ? (
          <>
            <a
              aria-label={parent.accessible ?? "Back to " + parent.label}
              href={parent.href}
              className="flex max-w-full min-w-0 items-center gap-2 text-sm wrap-anywhere text-muted-foreground hover:underline lg:shrink-0"
            >
              <Icon name={parent.icon} />
              {parent.label}
            </a>
            <span aria-hidden className="text-muted-foreground">
              /
            </span>
            <bdi
              className="truncate font-semibold"
              title={typeof title === "string" ? title : undefined}
            >
              {title}
            </bdi>
          </>
        ) : (
          <>
            <h1
              tabIndex={-1}
              ref={headingRef}
              className="shrink-0 text-lg font-[640] tracking-[-.035em] sm:text-title"
            >
              {title}
            </h1>
            {!simple && label && (
              <SignedIn>
                <span className="flex min-w-0 items-center gap-2 border-l pl-4 text-sm text-muted-foreground">
                  <Icon
                    name={across ? "layers" : workspace?.team ? "team" : "lock"}
                    className="size-4"
                  />
                  <span className="truncate" title={label}>
                    {label}
                  </span>
                </span>
              </SignedIn>
            )}
          </>
        )}
      </div>
      {!simple && (
        <SignedIn>
          {(workspace || across) &&
            (ready ? (
              <Suspense fallback={<Pending showHerdr={showHerdr} />}>
                <Connections
                  formatChecked={formatChecked}
                  key={across ? "all" : workspace?.id}
                  workspaceId={across ? undefined : workspace?.id}
                  personal={workspace?.id}
                  showHerdr={showHerdr}
                />
              </Suspense>
            ) : (
              <Pending showHerdr={showHerdr} />
            ))}
          {actions && <div className="page-actions">{actions}</div>}
        </SignedIn>
      )}
    </header>
  );
}
function Pending({ showHerdr }: { showHerdr: boolean }) {
  return (
    <div className="connection-status flex gap-3">
      {(showHerdr ? ["GitHub", "Herdr"] : ["GitHub"]).map((icon) => (
        <span
          key={icon}
          className="flex min-h-9 items-center gap-1.5 text-[13px] text-muted-foreground"
        >
          <ConnectionLabel github={icon === "GitHub"} />
        </span>
      ))}
    </div>
  );
}
