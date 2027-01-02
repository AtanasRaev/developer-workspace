"use client";

import { SUPPORTED_PROJECT_CURRENCIES } from "@devws/contracts/project-values";
import { useRef, useLayoutEffect, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";

export function Filters({
  path,
  currency,
  search,
  setSearch,
  label,
  children,
}: {
  children?: ReactNode;
  path?: string;
  currency?: string;
  search: string;
  setSearch: (value: string) => void;
  label: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (input.current) setSearch(input.current.value);
  }, [setSearch]);
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="grid min-w-0 flex-auto gap-1 font-medium">
        {label}
        <Input
          ref={input}
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      {children}
      {path && (
        <form action={path} method="get" className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 font-medium">
            Currency
            <Select name="currency" defaultValue={currency ?? ""}>
              <option value="">All</option>
              {SUPPORTED_PROJECT_CURRENCIES.map((code) => (
                <option key={code}>{code}</option>
              ))}
            </Select>
          </label>
          <Button type="submit" variant="outline">
            Apply
          </Button>
        </form>
      )}
    </div>
  );
}

export function Figures({
  label,
  columns,
  equalWidths = false,
  rows,
}: {
  label: string;
  columns: string[];
  equalWidths?: boolean;
  rows: { key: string; heading: ReactNode; values: ReactNode[] }[];
}) {
  return (
    <table
      role="table"
      aria-label={label}
      className="w-full table-fixed tabular-nums max-xl:grid max-xl:grid-cols-1 xl:text-[0.8125rem]"
    >
      <thead role="rowgroup" className="bg-muted text-xs max-xl:sr-only">
        <tr role="row">
          {columns.map((column, i) => (
            <th
              key={column}
              role="columnheader"
              scope="col"
              className={
                i
                  ? "px-2 py-3 text-right"
                  : equalWidths
                    ? "px-3 py-3 text-left"
                    : "w-1/5 px-3 py-3 text-left"
              }
            >
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="max-xl:grid max-xl:gap-3">
        {rows.map(({ key, heading, values }) => (
          <tr
            key={key}
            role="row"
            className="border-t bg-card max-xl:grid max-xl:grid-cols-1 max-xl:gap-2 max-xl:rounded-xl max-xl:border max-xl:p-4"
          >
            <th
              role="rowheader"
              scope="row"
              className="text-left align-top font-semibold xl:px-3 xl:py-4"
            >
              {heading}
            </th>
            {values.map((value, i) => (
              <td
                key={columns[i + 1]}
                role="cell"
                className="text-right align-top max-xl:grid max-xl:grid-cols-2 max-xl:gap-2 max-xl:border-t max-xl:pt-2 xl:px-2 xl:py-4"
              >
                <span aria-hidden="true" className="text-left text-muted-foreground xl:sr-only">
                  {columns[i + 1]}
                </span>
                <div>{value}</div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
