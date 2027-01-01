import { useLayoutEffect, useRef } from "react";
import { Temporal } from "@js-temporal/polyfill";
import { Button } from "@/components/ui/button";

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
  const day = unit === "day";
  const min = day ? "0001-01-01" : "0001-01";
  const field = useRef<HTMLInputElement>(null);
  const digits = useRef("");
  const editing = useRef(false);
  useLayoutEffect(() => {
    const input = field.current!;
    if (!editing.current && input.value !== value) input.value = value;
  }, [value]);

  function restore(input: HTMLInputElement) {
    digits.current = "";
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
        disabled={value === min}
        onClick={() => move(-1)}
      >
        ←
      </Button>
      <input
        type={day ? "date" : "month"}
        aria-label={"Activity " + unit}
        className="h-8 min-w-0 rounded-md border bg-background px-1 text-sm @max-[16rem]:order-first @max-[16rem]:w-full"
        min={min}
        max={max}
        ref={field}
        defaultValue={value}
        onBlur={(event) => restore(event.currentTarget)}
        onPointerDown={() => {
          digits.current = "";
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") restore(event.currentTarget);
          digits.current = /^\d$/.test(event.key) ? (digits.current + event.key).slice(-4) : "";
        }}
        onChange={(event) => {
          const input = event.currentTarget;
          const year = input.value.slice(0, 4);
          // Native date fields pad a partially typed year with leading zeros.
          // Time also accepts real four-digit years such as 0002.
          const partial =
            year !== value.slice(0, 4) &&
            year.startsWith("0") &&
            digits.current !== "" &&
            digits.current !== year;
          editing.current =
            !input.validity.valid ||
            input.value < min ||
            input.value > max ||
            input.value.length !== max.length ||
            partial;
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
        →
      </Button>
    </div>
  );
}
