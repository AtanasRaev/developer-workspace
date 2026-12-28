import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { Icon, type IconName } from "@/components/ui/icon";

export function Panel({
  title,
  icon,
  children,
}: {
  title: string;
  icon: IconName;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0 gap-0 divide-y py-0 text-sm">
      <h2 className="flex items-center gap-2 px-5 py-4 text-base font-semibold">
        <Icon name={icon} className="text-accent-foreground" />
        {title}
      </h2>
      {children}
    </Card>
  );
}

export function Row({
  title,
  hint,
  children,
  feedback,
}: {
  title: ReactNode;
  hint: ReactNode;
  children?: ReactNode;
  feedback?: ReactNode;
}) {
  return (
    <div className="grid gap-2 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 grow basis-36">
          <h3 className="font-medium wrap-anywhere">{title}</h3>
          <p className="mt-1 text-muted-foreground">{hint}</p>
        </div>
        {children}
      </div>
      {feedback}
    </div>
  );
}
