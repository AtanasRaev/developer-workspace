import { useHydrated } from "@/components/app/use-hydrated";
import { useLayoutEffect, useRef } from "react";
import { Temporal } from "@js-temporal/polyfill";
import { Icon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { activityMinimum } from "./activity-data";

export function CalendarControl({
  value,
  max,
  choose,
  unit,
}: {
  value: string;
  max: string;
  choose: (value: string) => void;
  unit: "day" | "month";
}) {
  const ready = useHydrated();
  const day = unit === "day";
  const min = activityMinimum[unit];
  const field = useRef<HTMLInputElement>(null);
  const editing = useRef(false);
  useLayoutEffect(() => {
    const input = field.current!;
    if (!editing.current && input.value !== value) input.value = value;
  }, [value]);

  function restore(input: HTMLInputElement) {
    editing.current = false;
    input.value = value;
  }

  function move(n: number) {
    choose(
      day
        ? Temporal.PlainDate.from(value).add({ days: n }).toString()
        : Temporal.PlainYearMonth.from(value).add({ months: n }).toString(),
    );
  }
  return (
    <div className="flex max-w-full min-w-0 items-center gap-1 @max-[16rem]:flex-wrap @max-[16rem]:justify-between">
      <Button
        variant="outline"
        type="button"
        className="size-8 p-0"
        aria-label={"Previous " + unit}
        disabled={value <= min}
        onClick={() => move(-1)}
      >
        <Icon name="down" className="size-4 rotate-90" />
      </Button>
      <input
        disabled={!ready}
        type={day ? "date" : "month"}
        aria-label={"Activity " + unit}
        className="h-8 min-w-0 rounded-md border bg-background px-1 text-sm @max-[16rem]:order-first @max-[16rem]:w-full"
        min={min}
        max={max}
        ref={field}
        defaultValue={value}
        onBlur={(event) => restore(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === "Escape") restore(event.currentTarget);
        }}
        onChange={(event) => {
          const input = event.currentTarget;
          editing.current =
            !input.validity.valid ||
            input.value < min ||
            input.value > max ||
            input.value.length !== max.length;
          if (!editing.current) choose(input.value);
        }}
      />
      <Button
        variant="outline"
        type="button"
        className="size-8 p-0"
        aria-label={"Next " + unit}
        disabled={value >= max}
        onClick={() => move(1)}
      >
        <Icon name="down" className="size-4 -rotate-90" />
      </Button>
    </div>
  );
}
