import type { HerdrMonitoringSummary } from "@devws/contracts/herdr-monitoring";
import type { HerdrDeviceItem as Device } from "@devws/contracts/herdr-values";
import { directoryReader, isId } from "./directory-read";
import { coverageLabels, freshnessLabels } from "./herdr-agent-labels";
import { shortHerdrId } from "./herdr-format";
import { historyLabels } from "./herdr-labels";
import { readSummary, type Summary } from "./herdr-navigation";

export type Snapshot = {
  devices: Device[];
  monitoring: HerdrMonitoringSummary;
  unread: Summary["unread"];
};

export type Edit = {
  device: Device;
  label: string;
  action: "rename" | "revoke";
  name: string;
};

export function deviceLabels(devices: Device[]) {
  return historyLabels(
    devices.map(({ id, name }) => ({
      id,
      name: name ?? "Unnamed device · " + shortHerdrId(id),
    })),
  );
}

export function unchanged(edit: Edit, devices: Device[], labels = deviceLabels(devices)) {
  const { device, label } = edit;
  const row = devices.find((item) => item.id === device.id);
  return (
    row &&
    row.name === device.name &&
    row.revokedAt === device.revokedAt &&
    labels.get(device.id) === label
  );
}

type Read = ReturnType<typeof directoryReader>;
const timestamp = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

export function validDevice(row: Device) {
  return (
    isId(row.id) &&
    timestamp(row.createdAt) &&
    (row.name == null || typeof row.name === "string") &&
    (row.revokedAt === null || timestamp(row.revokedAt))
  );
}

async function get(read: Read, url: string) {
  const response = await read(url, { redirect: "error" });
  const { data, error } = await response.json();
  if (response.status !== 200 || error !== undefined) throw new Error();
  return data;
}

export async function readDevices(read: Read, path: string): Promise<Device[]> {
  const items = await get(read, path);
  if (!Array.isArray(items) || !items.every(validDevice)) throw new Error();
  return items;
}

export async function readPage(read: Read, workspaceId: string): Promise<Snapshot> {
  const api = "/api/v1/workspaces/" + workspaceId + "/";
  const [devices, monitoring, alerts] = await Promise.all([
    readDevices(read, api + "herdr-devices"),
    get(read, api + "herdr-monitoring?deviceLimit=20") as Promise<HerdrMonitoringSummary>,
    readSummary(read, workspaceId),
  ]);
  if (
    !timestamp(monitoring.checkedAt) ||
    !Array.isArray(monitoring.devices) ||
    !monitoring.devices.every(
      (d) =>
        isId(d.id) &&
        Object.hasOwn(freshnessLabels, d.freshness) &&
        Object.hasOwn(coverageLabels, d.coverage) &&
        (d.lastHeartbeatAt === null || timestamp(d.lastHeartbeatAt)),
    )
  )
    throw new Error();
  return { devices, monitoring, unread: alerts.unread };
}
