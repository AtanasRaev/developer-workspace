import {
  HerdrDeviceItem,
  HerdrEnrollmentInput,
  RenameHerdrDeviceInput,
} from "@devws/contracts/herdr-values";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import DevicesPage from "@/app/(app)/app/workspaces/[workspaceId]/herdr-devices/page";
import MonitoringPage from "@/app/(app)/app/workspaces/[workspaceId]/herdr-monitoring/page";
import { GET as accountExport } from "@/app/api/v1/account/export.zip/route";
import {
  DELETE as revoke,
  PATCH as rename,
} from "@/app/api/v1/workspaces/[id]/herdr-devices/[deviceId]/route";
import { GET as list, POST as enroll } from "@/app/api/v1/workspaces/[id]/herdr-devices/route";
import { GET as monitor } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/route";
import { getDb } from "@/lib/db";
import { BASE_URL } from "../setup/auth-request";
import { exportFiles } from "../setup/export-zip";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ cookie }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

const db = getDb();
let cookie: string;
let id: string;

beforeEach(async () => {
  await resetTestDatabase(db);
  const owner = await createSignedInUser(db, "names@example.com");
  cookie = owner.cookie;
  id = (await db.workspace.findFirstOrThrow({ where: { ownerId: owner.userId } })).id;
});

function request(method = "GET", body?: unknown, origin = BASE_URL) {
  return new Request(`${BASE_URL}/api/v1/workspaces/${id}/herdr-devices`, {
    method,
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function context(deviceId?: string) {
  return { params: Promise.resolve({ id, deviceId }) };
}

async function register(name?: string) {
  const response = await enroll(request("POST", { enroll: true, name }), context());
  expect(response.status).toBe(201);
  return (await response.json()).data as HerdrDeviceItem;
}

it("keeps the ID, accepts duplicate names and exports the latest name after revocation", async () => {
  const first = await register();
  expect(first.name).toBeNull();
  const old = { id: first.id, createdAt: first.createdAt, revokedAt: null };
  expect(HerdrDeviceItem.parse(old)).toEqual(old);
  const second = await register("  Desk  ");
  expect(second.name).toBe("Desk");
  const ctx = context(first.id);
  const change = async (name: string | null) => {
    const response = await rename(request("PATCH", { name }), ctx);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()).data;
  };
  expect(await change("  Desk  ")).toEqual({ ...old, name: "Desk" });
  expect(await change("Office")).toEqual({ ...old, name: "Office" });
  expect(await change(null)).toEqual({ ...old, name: null });
  const revoked = (await (await revoke(request("DELETE", {}), ctx)).json()).data;
  expect(revoked).toEqual({ ...old, revokedAt: expect.any(String) });
  const named = { ...revoked, name: "Archive" };
  expect(await change(named.name)).toEqual(named);
  const devices = (await (await list(request(), context())).json()).data;
  expect(devices).toContainEqual(named);
  expect(devices).toContainEqual(expect.objectContaining({ id: second.id, name: "Desk" }));
  const monitoring = await monitor(request(), context());
  expect(monitoring.status).toBe(200);
  expect(await monitoring.text()).not.toContain(named.name);
  const files = await exportFiles(await accountExport(request()));
  expect(JSON.parse(files["herdrDevices.json"]!)).toContainEqual(expect.objectContaining(named));
});

it("rejects invisible names on writes and keeps earlier names readable", async () => {
  const device = await register("Desk");
  for (const name of [
    "\u200b",
    "\u2060",
    "\u180e",
    "\u00ad",
    "\ufe0f",
    "\u2800",
    "\u115f",
    "\u3164",
    " \u0300\u200d ",
  ]) {
    expect(HerdrEnrollmentInput.safeParse({ enroll: true, name }).success).toBe(false);
    expect(RenameHerdrDeviceInput.safeParse({ name }).success).toBe(false);
  }
  await db.herdrDevice.update({ where: { id: device.id }, data: { name: "\u200b" } });
  expect((await list(request(), context())).status).toBe(200);
  const logs = captureLogs();
  try {
    expect((await rename(request("PATCH", { name: "👩‍💻" }), context(device.id))).status).toBe(200);
    expect(logs.lines().map((line) => line.event)).not.toContain("api.request");
  } finally {
    logs.restore();
  }
});

it("shows plain text beside the matching ID on both pages", async () => {
  const named = await register("<Desk>");
  const unnamed = await register();
  const params = Promise.resolve({ workspaceId: id });
  for (const page of [
    await DevicesPage({ params }),
    await MonitoringPage({ params, searchParams: Promise.resolve({}) }),
  ]) {
    const html = renderToStaticMarkup(page);
    expect(html).toContain(named.id + " · <bdi>&lt;Desk&gt;</bdi>");
    expect(html).toContain(unnamed.id);
    expect(html).not.toContain(unnamed.id + " ·");
  }
});

it("checks names before trimming and enforces the same saved values in PostgreSQL", async () => {
  const max = "🖥".repeat(60);
  const device = await register(`\u00a0${max}\u3000`);
  expect(device.name).toBe(max);
  expect((await register("X")).name).toBe("X");
  const invalid = [
    "",
    "   ",
    max + "x",
    "a\u0001b",
    "a\u007fb",
    "a\u0085b",
    "\tX",
    "X\n",
    "X\r",
    "X\u2028",
    "\u2029X",
    "a\u061cb",
    "a\u200eb",
    "a\u200fb",
    "a\u202ab",
    "a\u202eb",
    "a\u2066b",
    "a\u2069b",
  ];
  for (const name of invalid) {
    expect(HerdrEnrollmentInput.safeParse({ enroll: true, name }).success).toBe(false);
    expect(RenameHerdrDeviceInput.safeParse({ name }).success).toBe(false);
  }
  for (const name of [...invalid, " X", "X\u00a0", "\ufeffX", "X\u3000"]) {
    await expect(
      db.$executeRaw`UPDATE "HerdrDevice" SET name=${name} WHERE id=${device.id}::uuid`,
    ).rejects.toMatchObject({
      code: "P2010",
      meta: {
        driverAdapterError: {
          cause: { code: "23514", message: expect.stringContaining("HerdrDevice_name_check") },
        },
      },
    });
  }
  for (const body of [
    {},
    { name: 2 },
    { name: "private\u0000" },
    { name: "private\ud800" },
    { name: "private", extra: true },
  ]) {
    const response = await rename(request("PATCH", body), context(device.id));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("private");
  }
  expect((await enroll(request("POST", { enroll: true, name: null }), context())).status).toBe(400);
});

it("requires the permitted Origin and a current owner even with a saved membership", async () => {
  const device = await register("Personal");
  const patch = (origin?: string) =>
    rename(request("PATCH", { name: "Other" }, origin), context(device.id));
  expect((await patch("https://invalid.example")).status).toBe(403);
  const next = await createSignedInUser(db, "next@example.com");
  await db.workspace.deleteMany({ where: { ownerId: next.userId } });
  await db.workspace.update({
    where: { id },
    data: { ownerId: next.userId, members: { create: { userId: next.userId, role: "OWNER" } } },
  });
  expect((await patch()).status).toBe(404);
  expect((await list(request(), context())).status).toBe(404);
  // A new Personal workspace cannot change the old device. The new owner cannot either.
  const ownerId = (await db.herdrDevice.findUniqueOrThrow({ where: { id: device.id } })).userId;
  const replacement = await db.workspace.findFirstOrThrow({ where: { ownerId, type: "PERSONAL" } });
  const body = request("PATCH", { name: "Other" });
  expect(
    (await rename(body, { params: Promise.resolve({ id: replacement.id, deviceId: device.id }) }))
      .status,
  ).toBe(404);
  cookie = next.cookie;
  expect((await patch()).status).toBe(404);
  expect((await (await list(request(), context())).json()).data).toEqual([]);
  expect((await db.herdrDevice.findUniqueOrThrow({ where: { id: device.id } })).name).toBe(
    "Personal",
  );
});
