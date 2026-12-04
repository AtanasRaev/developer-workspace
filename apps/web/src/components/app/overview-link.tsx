import type { ComponentProps } from "react";

export function OverviewLink(props: Omit<ComponentProps<"a">, "href">) {
  // Load a new document so browser history cannot reuse Next.js dashboard data.
  return <a {...props} href="/app" />;
}
