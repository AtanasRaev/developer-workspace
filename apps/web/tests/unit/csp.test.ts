import { describe, expect, it } from "vitest";
import { buildCsp, createNonce } from "@/lib/security/csp";

describe("createNonce", () => {
  it("returns 16 random bytes in base64", () => {
    const nonce = createNonce();
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(atob(nonce)).toHaveLength(16);
  });

  it("returns a different value each time", () => {
    const values = new Set(Array.from({ length: 200 }, () => createNonce()));
    expect(values.size).toBe(200);
  });
});

describe("buildCsp", () => {
  const nonce = "AAAAAAAAAAAAAAAAAAAAAA==";

  it("returns the production policy", () => {
    expect(buildCsp(nonce, { dev: false })).toBe(
      [
        "default-src 'self'",
        `script-src 'self' 'nonce-${nonce}'`,
        `style-src 'self' 'nonce-${nonce}'`,
        "img-src 'self' blob: data:",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "upgrade-insecure-requests",
      ].join("; "),
    );
  });

  it("adds 'unsafe-eval' and omits upgrade-insecure-requests in development only", () => {
    const dev = buildCsp(nonce, { dev: true });
    expect(dev).toContain(`script-src 'self' 'nonce-${nonce}' 'unsafe-eval'`);
    expect(dev).not.toContain("strict-dynamic");
    expect(dev).not.toContain("upgrade-insecure-requests");
    expect(buildCsp(nonce, { dev: false })).not.toContain("unsafe-eval");
  });

  it("allows inline styles in development only, without a nonce in style-src", () => {
    // A nonce in the directive would make the browser ignore 'unsafe-inline'.
    expect(buildCsp(nonce, { dev: true })).toContain("style-src 'self' 'unsafe-inline';");
    expect(buildCsp(nonce, { dev: true })).not.toContain(`style-src 'self' 'nonce-`);
    expect(buildCsp(nonce, { dev: false })).toContain(`style-src 'self' 'nonce-${nonce}';`);
  });

  it("never allows inline scripts or eval in production", () => {
    const policy = buildCsp(nonce, { dev: false });
    expect(policy).not.toContain("unsafe-inline");
    expect(policy).not.toContain("unsafe-eval");
  });
});
