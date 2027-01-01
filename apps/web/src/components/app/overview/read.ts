import { Temporal } from "@js-temporal/polyfill";
import { preset } from "../work-history/query";
import { directoryReader } from "../directory-read";
type Deny = ((message: string) => void) | null;

export function month(zone: string | null) {
  const now = Temporal.Now.instant();
  let date;
  try {
    date = now.toZonedDateTimeISO(zone ?? "UTC");
  } catch {
    date = now.toZonedDateTimeISO("UTC");
  }
  return {
    today: date.toPlainDate().toString(),
    ...preset("month", date.toPlainDate().toString()),
    zone: date.timeZoneId,
  };
}

export function dataReader(signal: AbortSignal, deny: Deny) {
  const read = directoryReader(signal, deny);
  return async function data<T>(url: string, body?: object): Promise<T> {
    const response = await read(
      url,
      body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : undefined,
    );
    const { data } = await response.json();
    if (data == null) throw new Error();
    return data;
  };
}
