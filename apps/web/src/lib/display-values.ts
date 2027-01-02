export function shortDuration(
  seconds: number,
  mode: "short" | "exact" | "axis" | "timer" = "short",
) {
  if (mode === "timer") {
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
  }
  if (mode === "axis" && seconds % 3600 === 0) return seconds / 3600 + "h";
  if (seconds === 0) return "0m";
  if (seconds < 60 && mode === "short") return "<1m";
  const minutes = Math.floor(seconds / 60);
  const parts: string[] = [];
  if (minutes >= 60) {
    parts.push(Math.floor(minutes / 60) + "h", String(minutes % 60).padStart(2, "0") + "m");
  } else if (minutes) parts.push(minutes + "m");
  const remainder = Math.floor(seconds) % 60;
  if (mode !== "short" && remainder) parts.push(remainder + "s");
  return parts.join(" ") || "<1s";
}

export function money(
  amount: string,
  currency: string,
  mode: "received" | "figure" | "exact" = "received",
) {
  if (mode === "exact") return amount + " " + currency;
  const figure = mode === "figure" || !/\.\d*[1-9]/.test(amount);
  const format = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    ...(figure ? { maximumFractionDigits: 0, minimumFractionDigits: 0 } : {}),
  });
  // Intl accepts decimal strings. Do not lose precision in a conversion to Number.
  return (format.format as (value: number | string) => string)(amount);
}
