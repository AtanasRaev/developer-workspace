import { request } from "@/components/app/github/request";
import { READ_STATUS, requestStatus, snapshots } from "@/lib/api/connection-status";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { apiFetch, guardNavigation } from "@/lib/api/client";

afterEach(() => vi.unstubAllGlobals());

it("uses the rendered account and keeps the original request options", async () => {
  const send = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("document", {
    getElementById: (id: string) => id === "page-account" && { dataset: { userId: "page" } },
  });
  await apiFetch("/api/v1/me", {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-expected-user-id": "override" },
  });
  expect(send).toHaveBeenCalledWith("/api/v1/me", {
    method: "PATCH",
    headers: new Headers({ "content-type": "application/json", "x-expected-user-id": "page" }),
  });
});

it.each([null, { dataset: {} }])(
  "stops requests when the frame has no account (%j)",
  async (frame) => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    vi.stubGlobal("document", { getElementById: () => frame });
    expect((await apiFetch("/api/v1/me", { method: "DELETE" })).status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  },
);

it("keeps browser requests to the application API in apiFetch", () => {
  const exceptions = new Set([
    "lib/api/client.ts", // The shared browser request.
    "modules/identity/verification-mail.ts", // Server mail delivery.
    "modules/github-repositories/provider.ts", // Server GitHub API.
    "modules/github-repositories/app-provider.ts", // Server GitHub App.
  ]);
  const direct = [];
  for (const file of readdirSync("src", { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(file) || file.includes("generated/") || exceptions.has(file)) continue;
    let source = readFileSync("src/" + file, "utf8");
    // Better Auth accepts only the named /api/auth paths. Security also calls v1.
    if (file === "modules/identity/auth-client.ts" && !source.includes("/api/v1/")) continue;
    if (file === "components/app/settings/security.tsx")
      source = source.replace('path.startsWith("/api/auth/") ? fetch : apiFetch', "");
    if (/\bfetch\b(?!:)|\bXMLHttpRequest\b|\bsendBeacon\b/.test(source)) direct.push(file);
  }
  expect(direct).toEqual([]);
});

it("sends a write with the original cancellation signal and lifetime", async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("document", { getElementById: () => ({ dataset: { userId: "page" } }) });
  const controller = new AbortController();
  const response = apiFetch("/api/v1/feedback", {
    method: "POST",
    body: "{}",
    signal: controller.signal,
  });
  const options = send.mock.lastCall![1]!;
  expect(options.keepalive).toBeUndefined();
  expect(options.signal).toBe(controller.signal);
  controller.abort();
  expect(options.signal?.reason).toBe(controller.signal.reason);
  await response;
});

it("prevents a prefetched response for another account from entering the router", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response("Private", { headers: { "x-account-changed": "1" } }));
  const deny = vi.fn();
  const router = vi.fn();
  vi.stubGlobal("window", { fetch: send });
  vi.stubGlobal("location", new URL("https://app.example.test/app"));
  const restore = guardNavigation("original", deny);
  void window
    .fetch("/app/tasks", { headers: { rsc: "1", "next-router-prefetch": "1" } })
    .then(router);
  await vi.waitFor(() => expect(deny).toHaveBeenCalledOnce());
  expect(new Headers(send.mock.lastCall![1]?.headers).get("x-expected-user-id")).toBe("original");
  expect(router).not.toHaveBeenCalled();
  restore();
  expect(window.fetch).toBe(send);
});

it("drops status for every scope only when the page accepts a connection change", async () => {
  const marker = Object.assign(new EventTarget(), { dataset: { userId: "page" } });
  vi.stubGlobal("document", { getElementById: () => marker });
  const changed = vi.fn();
  marker.addEventListener(READ_STATUS, changed);
  const send = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", send);
  const path = "/api/v1/workspaces/team/projects/project/github-repository";
  const cache = new Map();
  snapshots.set(marker, cache);
  await apiFetch(path);
  await apiFetch(path + "/ci-status", { method: "POST" });
  send.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await apiFetch(path, { method: "POST" });
  expect(changed).not.toHaveBeenCalled();
  expect(snapshots.get(marker)).toBe(cache);
  await apiFetch(path + "/flow", { method: "POST" });
  expect(changed).not.toHaveBeenCalled();
  requestStatus();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed.mock.calls[0]![0]).not.toHaveProperty("detail");
  expect(snapshots.has(marker)).toBe(false);
});

it("requests status after a GitHub refusal only on a list", async () => {
  const marker = Object.assign(new EventTarget(), { dataset: { userId: "page" } });
  vi.stubGlobal("document", { getElementById: () => marker });
  const read = vi.fn();
  marker.addEventListener(READ_STATUS, read);
  const code = "github_binding_unavailable";
  vi.stubGlobal("fetch", async () =>
    Response.json({ error: { details: [{ code }] } }, { status: 409 }),
  );
  const path = "/api/v1/workspaces/team/projects/project/github-repository";
  await expect(request(path)).rejects.toMatchObject({ code });
  expect(read).not.toHaveBeenCalled();
  await expect(request(path + "/issues", { list: true })).rejects.toMatchObject({ code });
  expect(read).toHaveBeenCalledOnce();
});
