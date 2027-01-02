import { useHydrated } from "@/components/app/use-hydrated";
import { useLayoutEffect, useRef } from "react";
import { Temporal } from "@js-temporal/polyfill";
import { Icon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { shortDay } from "@/lib/display";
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

  function openCalendar() {
    const input = field.current!;
    if (input.showPicker) input.showPicker();
    else input.focus();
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
        className={
          day
            ? "size-8 border-0 bg-transparent p-0 text-muted-foreground disabled:bg-transparent disabled:opacity-40"
            : "size-8 p-0"
        }
        aria-label={"Previous " + unit}
        disabled={!ready || value <= min}
        onClick={() => move(-1)}
      >
        <Icon name="down" className="size-4 rotate-90" />
      </Button>
      <div
        className={
          day
            ? "relative flex h-8 min-w-28 items-center justify-center text-muted-foreground"
            : "contents"
        }
      >
        <input
          disabled={!ready}
          type={day ? "date" : "month"}
          aria-label={"Activity " + unit}
          className={
            day
              ? "peer pointer-events-none absolute inset-0 h-8 w-full min-w-0 rounded bg-card text-xs opacity-0 focus:pointer-events-auto focus:opacity-100"
              : "h-8 min-w-0 rounded-md border bg-background px-1 text-sm @max-[16rem]:order-first @max-[16rem]:w-full"
          }
          min={min}
          max={max}
          ref={field}
          defaultValue={value}
          onBlur={(event) => restore(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === "Escape") restore(event.currentTarget);
            if (day && event.key === "Enter") {
              event.preventDefault();
              openCalendar();
            }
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
        {day && (
          <button
            type="button"
            disabled={!ready}
            className="flex h-8 w-full items-center justify-center gap-2 rounded peer-focus:invisible"
            tabIndex={-1}
            onClick={openCalendar}
          >
            <Icon name="calendar" className="size-4" />
            <span className="sr-only">Open calendar for </span>
            {value === max && "Today, "}
            {shortDay(value, max)}
          </button>
        )}
      </div>
      <Button
        variant="outline"
        type="button"
        className={
          day
            ? "size-8 border-0 bg-transparent p-0 text-muted-foreground disabled:bg-transparent disabled:opacity-40"
            : "size-8 p-0"
        }
        aria-label={"Next " + unit}
        disabled={!ready || value >= max}
        onClick={() => move(1)}
      >
        <Icon name="down" className="size-4 -rotate-90" />
      </Button>
    </div>
  );
}
