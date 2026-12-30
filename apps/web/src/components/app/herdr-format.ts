const utcDateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function formatHerdrTimestamp(value: string) {
  return `${utcDateTime.format(new Date(value))} UTC`;
}

export function formatHerdrDuration(milliseconds: number) {
  if (milliseconds > 0 && milliseconds < 1000) return "< 1 s";
  let seconds = Math.floor(milliseconds / 1000);
  const parts: string[] = [];
  for (const [unit, size] of [
    ["d", 86400],
    ["h", 3600],
    ["min", 60],
    ["s", 1],
  ] as const) {
    const count = Math.floor(seconds / size);
    if (count) parts.push(`${count} ${unit}`);
    seconds %= size;
  }
  return parts.join(" ") || "0 s";
}

export function shortHerdrId(id: string) {
  return id.slice(0, 8);
}

export function revokeDeviceName(deviceId: string, label = shortHerdrId(deviceId)) {
  return `Revoke device ${label}`;
}

export function workSessionLabel(label: string) {
  // The target API returns the project name followed by the ISO stop time.
  const separator = label.lastIndexOf(" / ");
  const timestamp = label.slice(separator + 3);
  return { project: label.slice(0, separator), timestamp };
}

export function workSessionText(label: string) {
  const { project, timestamp } = workSessionLabel(label);
  return `${project} / ${formatHerdrTimestamp(timestamp)}`;
}
