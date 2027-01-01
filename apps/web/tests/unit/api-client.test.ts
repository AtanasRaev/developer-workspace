import { readdirSync, readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { apiFetch, guardNavigation, leaveAccount } from "@/lib/api/client";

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

it("keeps a submitted write alive on account change and respects explicit cancellation", async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("document", { getElementById: () => ({ dataset: { userId: "page" } }) });
  for (const changed of [false, true]) {
    const controller = new AbortController();
    const submitted = apiFetch("/api/v1/feedback", {
      method: "POST",
      body: "{}",
      signal: controller.signal,
    });
    if (changed) leaveAccount();
    controller.abort();
    const options = send.mock.lastCall![1]!;
    expect(options.keepalive).toBe(true);
    expect(options.signal?.aborted).toBe(!changed);
    await submitted;
  }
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
