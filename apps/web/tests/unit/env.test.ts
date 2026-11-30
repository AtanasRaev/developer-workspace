import { describe, expect, it } from "vitest";
import { EnvValidationError, parseAuthEnv, parseDatabaseEnv } from "@/lib/env/server";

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
    });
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
});
