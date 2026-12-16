import { describe, expect, it } from "vitest";
import { CLIENT_IP_HEADER, withTrustedClientIp } from "@/lib/auth";

function request(headers: Record<string, string>): Request {
  return new Request("http://localhost:3000/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ email: "owner@example.com" }),
  });
}

describe("withTrustedClientIp", () => {
  it("with none, removes the client IP header and ignores all forwarded headers", () => {
    const result = withTrustedClientIp(
      request({
        [CLIENT_IP_HEADER]: "203.0.113.1",
        "x-forwarded-for": "203.0.113.2",
        "x-real-ip": "203.0.113.3",
        "x-vercel-forwarded-for": "203.0.113.4",
        forwarded: "for=203.0.113.5",
      }),
      "none",
      0,
    );
    expect(result.headers.get(CLIENT_IP_HEADER)).toBeNull();
  });

  it("with vercel, uses X-Forwarded-For and replaces a client value of the client IP header", () => {
    const result = withTrustedClientIp(
      request({ [CLIENT_IP_HEADER]: "203.0.113.1", "x-forwarded-for": "203.0.113.2" }),
      "vercel",
      0,
    );
    expect(result.headers.get(CLIENT_IP_HEADER)).toBe("203.0.113.2");
  });

  it("with vercel and no X-Forwarded-For, removes the client IP header", () => {
    const result = withTrustedClientIp(
      request({ [CLIENT_IP_HEADER]: "203.0.113.1", "x-real-ip": "203.0.113.3" }),
      "vercel",
      0,
    );
    expect(result.headers.get(CLIENT_IP_HEADER)).toBeNull();
  });

  it.each([
    [1, "203.0.113.1", "203.0.113.1"],
    [1, "203.0.113.1, 203.0.113.2", "203.0.113.2"],
    [2, "203.0.113.1, 203.0.113.2, 192.0.2.1", "203.0.113.2"],
    [2, "untrusted-prefix, ,\t2001:db8::1\t, 2001:db8::2", "2001:db8::1"],
    [1, "::ffff:203.0.113.2", "::ffff:203.0.113.2"],
  ])("selects the address for %i hops from %j", (hops, chain, address) => {
    const result = withTrustedClientIp(
      request({ "x-forwarded-for": chain, [CLIENT_IP_HEADER]: "192.0.2.2" }),
      "none",
      hops,
    );
    expect(result.headers.get(CLIENT_IP_HEADER)).toBe(address);
  });

  it.each([
    [1, ""],
    [1, " \t "],
    [1, "203.0.113.1,"],
    [2, "203.0.113.1, ,192.0.2.1"],
    [2, "203.0.113.1, unknown"],
    [2, "203.0.113.1"],
    [1, "203.0.113.1:443"],
    [1, "203.0.113.999"],
    [1, '"203.0.113.1"'],
    [1, "[2001:db8::1]:443"],
    [1, "fe80::1%eth0"],
  ])("uses no client address for %i hops from %j", (hops, chain) => {
    const result = withTrustedClientIp(
      request({ "x-forwarded-for": chain, [CLIENT_IP_HEADER]: "192.0.2.2" }),
      "none",
      hops,
    );
    expect(result.headers.get(CLIENT_IP_HEADER)).toBeNull();
  });

  it("uses no client address when the self-hosted proxy header is absent", () => {
    const result = withTrustedClientIp(request({ "x-real-ip": "203.0.113.1" }), "none", 1);
    expect(result.headers.get(CLIENT_IP_HEADER)).toBeNull();
  });

  it("keeps the method, the URL, the other headers and the body", async () => {
    const result = withTrustedClientIp(request({ origin: "http://localhost:3000" }), "none", 0);
    expect(result.method).toBe("POST");
    expect(result.url).toBe("http://localhost:3000/api/auth/sign-in/email");
    expect(result.headers.get("origin")).toBe("http://localhost:3000");
    expect(await result.json()).toEqual({ email: "owner@example.com" });
  });

  it("accepts a wrapped request, as Next.js gives it to the route", async () => {
    const original = request({ "x-forwarded-for": "203.0.113.2" });
    const wrapped = new Proxy(original, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const result = withTrustedClientIp(wrapped, "vercel", 0);
    expect(result.headers.get(CLIENT_IP_HEADER)).toBe("203.0.113.2");
    expect(await result.json()).toEqual({ email: "owner@example.com" });
  });

  it("keeps a GET request without a body", () => {
    const result = withTrustedClientIp(
      new Request("http://localhost:3000/api/auth/get-session", { method: "GET" }),
      "none",
      0,
    );
    expect(result.method).toBe("GET");
    expect(result.body).toBeNull();
  });
});
