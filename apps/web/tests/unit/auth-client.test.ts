import { describe, expect, it, vi } from "vitest";
import { postAuth } from "@/modules/identity/auth-client";
import { GENERIC_AUTH_ERROR, NETWORK_AUTH_ERROR } from "@/modules/identity/auth-errors";

function fakeFetch(response: Response | Error) {
  return vi.fn<typeof fetch>(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
}

describe("postAuth", () => {
  it("posts JSON same-origin without callbackURL or rememberMe", async () => {
    const fetchImpl = fakeFetch(Response.json({ token: "x" }));
    const result = await postAuth(
      "/api/auth/sign-in/email",
      { email: "a@example.com", password: "p" },
      fetchImpl,
    );
    expect(result).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("/api/auth/sign-in/email");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store" });
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({ email: "a@example.com", password: "p" });
  });

  it("sends an empty JSON object by default (sign-out)", async () => {
    const fetchImpl = fakeFetch(Response.json({ success: true }));
    await postAuth("/api/auth/sign-out", undefined, fetchImpl);
    expect(fetchImpl.mock.calls[0]![1]?.body).toBe("{}");
  });

  it("maps a failed response to its fixed message", async () => {
    const fetchImpl = fakeFetch(
      Response.json({ code: "INVALID_EMAIL_OR_PASSWORD", message: "server text" }, { status: 401 }),
    );
    expect(await postAuth("/api/auth/sign-in/email", {}, fetchImpl)).toEqual({
      ok: false,
      message: "The email or password is not correct.",
      fieldError: true,
    });
  });

  it("maps a 429 to a retry message", async () => {
    const fetchImpl = fakeFetch(
      new Response(JSON.stringify({ message: "Too many requests" }), {
        status: 429,
        headers: { "x-retry-after": "42" },
      }),
    );
    expect(await postAuth("/api/auth/sign-in/email", {}, fetchImpl)).toEqual({
      ok: false,
      message: "Too many attempts. Try again in 42 seconds.",
      fieldError: false,
    });
  });

  it("never shows a server message for a 500", async () => {
    const fetchImpl = fakeFetch(Response.json({ message: "secret detail" }, { status: 500 }));
    expect(await postAuth("/api/auth/sign-up/email", {}, fetchImpl)).toEqual({
      ok: false,
      message: GENERIC_AUTH_ERROR,
      fieldError: false,
    });
  });

  it("maps a network error to the network message", async () => {
    const fetchImpl = fakeFetch(new TypeError("Failed to fetch"));
    expect(await postAuth("/api/auth/sign-in/email", {}, fetchImpl)).toEqual({
      ok: false,
      message: NETWORK_AUTH_ERROR,
      fieldError: false,
    });
  });
});
