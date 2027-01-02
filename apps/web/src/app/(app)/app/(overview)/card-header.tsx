import type { ReactNode } from "react";

export function CardHeader({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <header className="flex min-h-13 flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs">
      <h2 className="mr-auto text-sm font-semibold" id={id}>
        {title}
      </h2>
      {children}
    </header>
  );
}
