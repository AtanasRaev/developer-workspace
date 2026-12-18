import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EnvValidationError, parseAuthEnv, parseDatabaseEnv } from "@/lib/env/server";

describe("Compose startup environment check", () => {
  const validEnv = {
    NODE_ENV: "production" as const,
    BETTER_AUTH_SECRET: "s".repeat(32),
    BETTER_AUTH_URL: "http://127.0.0.1:3000",
    DATABASE_URL: "postgresql://devws:synthetic@postgres:5432/devws",
    EMAIL_VERIFICATION_TRANSPORT: "resend",
    EMAIL_VERIFICATION_FROM: "sender@example.invalid",
    RESEND_API_KEY: "re_synthetic",
  };
  const script = resolve(import.meta.dirname, "../../scripts/validate-server-env.ts");

  it("rejects a live key at Compose startup", { timeout: 30_000 }, () => {
    const result = spawnSync(process.execPath, ["--conditions=react-server", script], {
      env: { ...validEnv, STRIPE_WEBHOOK_SECRET: "rk_live_synthetic" },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("STRIPE_WEBHOOK_SECRET must not contain a Stripe live-mode key.\n");
    expect(result.stdout).toBe("");
  });

  it.each([
    [
      { BETTER_AUTH_SECRET: "short-test-value" },
      "auth",
      "BETTER_AUTH_SECRET: must be at least 32 characters",
    ],
    [
      { BETTER_AUTH_URL: "https://user:synthetic-password@example.invalid" },
      "auth",
      "BETTER_AUTH_URL: must not contain credentials",
    ],
    [
      { TRUSTED_PROXY_HOPS: "-1" },
      "auth",
      "TRUSTED_PROXY_HOPS: must be a non-negative safe integer in decimal notation",
    ],
    [
      { AUTH_TRUSTED_PROXY: "vercel", TRUSTED_PROXY_HOPS: "1" },
      "auth",
      "TRUSTED_PROXY_HOPS: must be 0 when AUTH_TRUSTED_PROXY is vercel",
    ],
    [
      { DATABASE_URL: "mysql://devws:synthetic@postgres/devws" },
      "database",
      "DATABASE_URL: must be a postgres:// URL",
    ],
  ])(
    "exits with a fixed diagnostic for invalid input %j",
    { timeout: 30_000 },
    (override, group, rule) => {
      const result = spawnSync(process.execPath, ["--conditions=react-server", script], {
        env: { ...validEnv, ...override },
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toBe(`Invalid ${group} environment variables: ${rule}\n`);
      expect(result.stdout).toBe("");
    },
  );

  it(
    "refuses capture with the documented public Compose reverse proxy settings",
    { timeout: 30_000 },
    () => {
      const result = spawnSync(process.execPath, ["--conditions=react-server", script], {
        env: {
          ...validEnv,
          BETTER_AUTH_URL: "https://workspace.example.com",
          TRUSTED_PROXY_HOPS: "1",
          AUTH_TRUSTED_PROXY: "none",
          MAIL_TRANSPORT: "capture",
          EMAIL_VERIFICATION_TRANSPORT: "",
        },
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(
        /MAIL_TRANSPORT=capture requires a loopback origin, zero trusted proxy hops/,
      );
    },
  );

  it("warns that zero hops is for private single-user access", { timeout: 30_000 }, () => {
    const result = spawnSync(process.execPath, ["--conditions=react-server", script], {
      env: validEnv,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("TRUSTED_PROXY_HOPS=0 is for private single-user access only");
  });

  it.each([{ TRUSTED_PROXY_HOPS: "2" }, { AUTH_TRUSTED_PROXY: "vercel" }])(
    "accepts valid proxy settings without a database connection or warning",
    { timeout: 30_000 },
    (proxy) => {
      const result = spawnSync(process.execPath, ["--conditions=react-server", script], {
        env: { ...validEnv, ...proxy },
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
    },
  );
});

describe("parseDatabaseEnv", () => {
  it("accepts a postgres URL", () => {
    const url = "postgresql://user:secret@db.example.com:5432/devws_dev?sslmode=require";
    expect(parseDatabaseEnv({ DATABASE_URL: url })).toEqual({ DATABASE_URL: url });
  });

  it("accepts the postgres:// scheme", () => {
    const url = "postgres://user:secret@localhost/devws_dev";
    expect(parseDatabaseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it("rejects a missing DATABASE_URL and names the variable", () => {
    expect(() => parseDatabaseEnv({})).toThrow(EnvValidationError);
    expect(() => parseDatabaseEnv({})).toThrow(/DATABASE_URL/);
  });

  it("rejects a URL with another scheme", () => {
    expect(() => parseDatabaseEnv({ DATABASE_URL: "mysql://user:pw@localhost/db" })).toThrow(
      /DATABASE_URL: must be a postgres:\/\/ URL/,
    );
  });

  it("does not include the value in the error message", () => {
    const secret = "TOP-SECRET-PASSWORD";
    try {
      parseDatabaseEnv({ DATABASE_URL: `mysql://user:${secret}@localhost/db` });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
  });
});

describe("parseAuthEnv", () => {
  const secret = "s".repeat(32);
  const valid = { BETTER_AUTH_SECRET: secret, BETTER_AUTH_URL: "http://localhost:3000" };

  function messageOf(fn: () => unknown): string {
    try {
      fn();
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      return String(error);
    }
    return expect.unreachable();
  }

  it("accepts a valid auth environment", () => {
    expect(
      parseAuthEnv({
        ...valid,
        BETTER_AUTH_URL: "https://app.example.com",
        SIGNUP_ALLOWED_EMAILS: "a@example.com,b@example.com",
      }),
    ).toEqual({
      BETTER_AUTH_SECRET: secret,
      BETTER_AUTH_URL: "https://app.example.com",
      SIGNUP_ALLOWED_EMAILS: "a@example.com,b@example.com",
      AUTH_TRUSTED_PROXY: "none",
      TRUSTED_PROXY_HOPS: 0,
    });
  });

  it("uses AUTH_TRUSTED_PROXY=none when the variable is missing or empty", () => {
    expect(parseAuthEnv(valid).AUTH_TRUSTED_PROXY).toBe("none");
    expect(parseAuthEnv({ ...valid, AUTH_TRUSTED_PROXY: "" }).AUTH_TRUSTED_PROXY).toBe("none");
  });

  it.each(["none", "vercel"])("accepts AUTH_TRUSTED_PROXY=%s", (value) => {
    expect(parseAuthEnv({ ...valid, AUTH_TRUSTED_PROXY: value }).AUTH_TRUSTED_PROXY).toBe(value);
  });

  it.each(["0", "1", "2"])("parses TRUSTED_PROXY_HOPS=%s as a number", (value) => {
    expect(parseAuthEnv({ ...valid, TRUSTED_PROXY_HOPS: value }).TRUSTED_PROXY_HOPS).toBe(
      Number(value),
    );
  });

  it.each(["", "-1", "+1", "1.5", "1e2", "01", " 1", "1\n", "9007199254740992", "invalid"])(
    "rejects TRUSTED_PROXY_HOPS=%j",
    (value) => {
      expect(messageOf(() => parseAuthEnv({ ...valid, TRUSTED_PROXY_HOPS: value }))).toMatch(
        /TRUSTED_PROXY_HOPS: must be a non-negative safe integer in decimal notation/,
      );
    },
  );

  it.each(["Vercel", "VERCEL", " vercel", "vercel ", "true", "1", "cloudflare", "x-forwarded-for"])(
    "rejects AUTH_TRUSTED_PROXY=%j",
    (value) => {
      expect(messageOf(() => parseAuthEnv({ ...valid, AUTH_TRUSTED_PROXY: value }))).toMatch(
        /AUTH_TRUSTED_PROXY: must be one of: none, vercel/,
      );
    },
  );

  it("does not show a rejected AUTH_TRUSTED_PROXY value in the error message", () => {
    const value = "UNKNOWN-PROXY-VALUE-0001";
    const message = messageOf(() => parseAuthEnv({ ...valid, AUTH_TRUSTED_PROXY: value }));
    expect(message).not.toContain(value);
  });

  it("removes a trailing slash from BETTER_AUTH_URL", () => {
    expect(
      parseAuthEnv({ ...valid, BETTER_AUTH_URL: "http://localhost:3000/" }).BETTER_AUTH_URL,
    ).toBe("http://localhost:3000");
  });

  it("accepts a missing or empty SIGNUP_ALLOWED_EMAILS", () => {
    expect(parseAuthEnv(valid).SIGNUP_ALLOWED_EMAILS).toBeUndefined();
    expect(parseAuthEnv({ ...valid, SIGNUP_ALLOWED_EMAILS: "" }).SIGNUP_ALLOWED_EMAILS).toBe("");
  });

  it("accepts a secret of 32 characters and rejects a secret of 31 characters", () => {
    expect(parseAuthEnv(valid).BETTER_AUTH_SECRET).toBe(secret);
    expect(messageOf(() => parseAuthEnv({ ...valid, BETTER_AUTH_SECRET: "s".repeat(31) }))).toMatch(
      /BETTER_AUTH_SECRET: must be at least 32 characters/,
    );
  });

  it("rejects a missing BETTER_AUTH_SECRET and names the variable", () => {
    expect(messageOf(() => parseAuthEnv({ BETTER_AUTH_URL: valid.BETTER_AUTH_URL }))).toMatch(
      /BETTER_AUTH_SECRET/,
    );
  });

  it("rejects a missing BETTER_AUTH_URL and names the variable", () => {
    expect(messageOf(() => parseAuthEnv({ BETTER_AUTH_SECRET: secret }))).toMatch(
      /BETTER_AUTH_URL/,
    );
  });

  it.each(["ftp://localhost:3000", "javascript:alert(1)", "localhost:3000", "not a url"])(
    "rejects BETTER_AUTH_URL with a non-http scheme: %s",
    (url) => {
      expect(messageOf(() => parseAuthEnv({ ...valid, BETTER_AUTH_URL: url }))).toMatch(
        /BETTER_AUTH_URL: must be an http:\/\/ or https:\/\/ URL/,
      );
    },
  );

  it.each([
    "http://localhost:3000/app",
    "http://localhost:3000/?",
    "http://localhost:3000?next=1",
    "http://localhost:3000/#top",
    "http://localhost:3000#",
  ])("rejects BETTER_AUTH_URL that is not an origin only: %s", (url) => {
    expect(messageOf(() => parseAuthEnv({ ...valid, BETTER_AUTH_URL: url }))).toMatch(
      /BETTER_AUTH_URL: must be an origin only/,
    );
  });

  it("rejects BETTER_AUTH_URL with credentials", () => {
    expect(
      messageOf(() =>
        parseAuthEnv({ ...valid, BETTER_AUTH_URL: "http://user:pass@localhost:3000" }),
      ),
    ).toMatch(/BETTER_AUTH_URL: must not contain credentials/);
  });

  it("does not include the secret or the URL credentials in the error message", () => {
    const shortSecret = "TOP-SECRET-VALUE-31-CHARACTERS!";
    const message = messageOf(() =>
      parseAuthEnv({
        BETTER_AUTH_SECRET: shortSecret,
        BETTER_AUTH_URL: "https://admin:HUNTER2-PASSWORD@app.example.com/path",
      }),
    );
    expect(message).toMatch(/BETTER_AUTH_SECRET/);
    expect(message).toMatch(/BETTER_AUTH_URL/);
    expect(message).not.toContain(shortSecret);
    expect(message).not.toContain("HUNTER2-PASSWORD");
    expect(message).not.toContain("admin");
  });

  it.each([
    ["BETTER_AUTH_TRUSTED_ORIGINS", "https://evil.example.com,https://SECRET-ORIGIN.example.com"],
    ["BETTER_AUTH_SECRETS", "1:BYPASS-SECRET-VALUE"],
    ["BETTER_AUTH_TELEMETRY", "true"],
    ["BETTER_AUTH_TELEMETRY", "1"],
    ["BETTER_AUTH_TELEMETRY_ENDPOINT", "https://SECRET-TELEMETRY.example.com/ingest"],
  ])("rejects %s=%s because it bypasses validation", (name, value) => {
    const message = messageOf(() => parseAuthEnv({ ...valid, [name]: value }));
    expect(message).toMatch(new RegExp(`${name}: must not`));
    if (value.length > 1) {
      expect(message).not.toContain(value);
    }
  });

  it("does not include the value of a bypass variable in the error message", () => {
    const message = messageOf(() =>
      parseAuthEnv({
        ...valid,
        BETTER_AUTH_SECRETS: "2:LEAKED-ROTATION-SECRET,1:OLD-SECRET",
        BETTER_AUTH_TRUSTED_ORIGINS: "https://attacker.example.com",
      }),
    );
    expect(message).toMatch(/BETTER_AUTH_SECRETS: must not be set; use BETTER_AUTH_SECRET/);
    expect(message).toMatch(/BETTER_AUTH_TRUSTED_ORIGINS: must not be set; use BETTER_AUTH_URL/);
    expect(message).not.toContain("LEAKED-ROTATION-SECRET");
    expect(message).not.toContain("OLD-SECRET");
    expect(message).not.toContain("attacker.example.com");
  });

  it("accepts bypass variables that are unset or empty, and telemetry that is off", () => {
    const expected = {
      BETTER_AUTH_SECRET: secret,
      BETTER_AUTH_URL: "http://localhost:3000",
      AUTH_TRUSTED_PROXY: "none",
      TRUSTED_PROXY_HOPS: 0,
    };
    expect(parseAuthEnv(valid)).toEqual(expected);
    const parsed = parseAuthEnv({
      ...valid,
      BETTER_AUTH_TRUSTED_ORIGINS: "",
      BETTER_AUTH_SECRETS: "",
      BETTER_AUTH_TELEMETRY: "",
      BETTER_AUTH_TELEMETRY_ENDPOINT: "",
    });
    expect(parsed).toEqual(expected);
    expect(Object.keys(parsed).sort()).toEqual(
      [
        "AUTH_TRUSTED_PROXY",
        "BETTER_AUTH_SECRET",
        "BETTER_AUTH_URL",
        "SIGNUP_ALLOWED_EMAILS",
        "TRUSTED_PROXY_HOPS",
      ].sort(),
    );
    expect(parseAuthEnv({ ...valid, BETTER_AUTH_TELEMETRY: "false" })).toEqual(expected);
    expect(parseAuthEnv({ ...valid, BETTER_AUTH_TELEMETRY: "0" })).toEqual(expected);
  });
});

describe("hosted production environment", () => {
  const auth = {
    DEVWS_DEPLOYMENT: "production",
    BETTER_AUTH_SECRET: "s".repeat(32),
    BETTER_AUTH_URL: "https://production.example.com",
    AUTH_TRUSTED_PROXY: "vercel",
    SIGNUP_ALLOWED_EMAILS: " First@Example.com , second@example.com ",
    EMAIL_VERIFICATION_TRANSPORT: "resend",
    EMAIL_VERIFICATION_FROM: "sender@example.invalid",
    RESEND_API_KEY: "re_synthetic",
  };
  const runtimeUrl =
    "postgresql://devws_app_runtime:synthetic@ep-test-pooler.region.aws.neon.tech/devws_prod?sslmode=verify-full";
  const database = {
    DEVWS_DEPLOYMENT: "production",
    DATABASE_URL: runtimeUrl,
    PRODUCTION_DB_ENDPOINT: "ep-test.region.aws.neon.tech",
  };

  it("accepts invite-only authentication through Vercel and the pooled runtime login", () => {
    expect(parseAuthEnv(auth)).toMatchObject({
      AUTH_TRUSTED_PROXY: "vercel",
      TRUSTED_PROXY_HOPS: 0,
      SIGNUP_ALLOWED_EMAILS: auth.SIGNUP_ALLOWED_EMAILS,
    });
    expect(parseDatabaseEnv(database)).toEqual({ DATABASE_URL: runtimeUrl });
  });

  it.each([undefined, "", "  ,  ", "missing-domain", "a@example.com, invalid"])(
    "rejects an empty or invalid allowlist (%s)",
    (SIGNUP_ALLOWED_EMAILS) => {
      expect(() => parseAuthEnv({ ...auth, SIGNUP_ALLOWED_EMAILS })).toThrow(
        /SIGNUP_ALLOWED_EMAILS/,
      );
    },
  );
  it.each([undefined, "none"])("requires Vercel proxy mode (%s)", (AUTH_TRUSTED_PROXY) => {
    expect(() => parseAuthEnv({ ...auth, AUTH_TRUSTED_PROXY })).toThrow(/AUTH_TRUSTED_PROXY/);
  });
  it("rejects insecure origins", () => {
    expect(() =>
      parseAuthEnv({ ...auth, BETTER_AUTH_URL: "http://production.example.com" }),
    ).toThrow(/must use HTTPS/);
  });
  it.each(["", "false", "true"])(
    "rejects a present open-registration flag (%j)",
    (ALLOW_OPEN_REGISTRATION) => {
      expect(() => parseAuthEnv({ ...auth, ALLOW_OPEN_REGISTRATION })).toThrow(
        /ALLOW_OPEN_REGISTRATION/,
      );
    },
  );
  it.each([
    runtimeUrl.replace("devws_app_runtime", "devws_prod_migrate"),
    runtimeUrl.replace("-pooler", ""),
    runtimeUrl.replace("ep-test", "ep-clone"),
    runtimeUrl.replace("/devws_prod", "/devws_dev"),
    runtimeUrl.replace("verify-full", "require"),
    `${runtimeUrl}&user=devws_prod_migrate`,
  ])("rejects a wrong database target or connection option", (DATABASE_URL) => {
    expect(() => parseDatabaseEnv({ ...database, DATABASE_URL })).toThrow(
      /production runtime role/,
    );
  });
  it("rejects a migration URL in the app environment", () => {
    expect(() => parseDatabaseEnv({ ...database, DIRECT_URL: "synthetic" })).toThrow(/DIRECT_URL/);
  });
});
