import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { GET, POST } from "@/app/api/auth/[...all]/route";
import { getAuth } from "@/lib/auth";
import { type CapturedLogs, captureLogs, withoutTime } from "../setup/logs";

vi.mock("@/lib/auth", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/auth")>();
  return { ...actual, getAuth: vi.fn() };
});

const getAuthMock = vi.mocked(getAuth);
const MARKER = "SYNTHETIC-SECRET-MARKER-7f3a";
const REQUEST_ID = "01890000-0000-7000-8000-0000000000d1";

class EnvValidationError extends Error {
  override name = "EnvValidationError";
}

let logs: CapturedLogs;
let stderrSpy: MockInstance;
let consoleSpies: MockInstance[];

beforeEach(() => {
  logs = captureLogs();
  stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
});

afterEach(() => {
  logs.restore();
  stderrSpy.mockRestore();
  for (const spy of consoleSpies) spy.mockRestore();
  getAuthMock.mockReset();
});

function allOutput(): string {
  const stderr = stderrSpy.mock.calls.map((args) => String(args[0])).join("");
  const consoleText = consoleSpies
    .flatMap((spy) => spy.mock.calls)
    .map((args) =>
      args
        .map((a: unknown) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a)))
        .join(" "),
    )
    .join("\n");
  return `${logs.text()}\n${stderr}\n${consoleText}`;
}

describe("/api/auth route: errors that escape getAuth()", () => {
  it.each([
    ["GET", GET, "/api/auth/ok"],
    ["POST", POST, "/api/auth/sign-in/email"],
  ] as const)(
    "%s returns the fixed 500 body and logs only the class name",
    async (method, handler, path) => {
      getAuthMock.mockImplementation(() => {
        throw new EnvValidationError(`Invalid auth environment variables: ${MARKER}`);
      });
      const res = await handler(
        new Request(`http://localhost:3000${path}`, {
          method,
          headers: { "x-request-id": REQUEST_ID },
        }),
      );

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({
        code: "INTERNAL_SERVER_ERROR",
        message: "Internal server error.",
      });
      expect(res.headers.get("x-request-id")).toBe(REQUEST_ID);

      const lines = logs.lines();
      expect(lines).toHaveLength(1);
      expect(withoutTime(lines[0]!)).toEqual({
        level: "error",
        requestId: REQUEST_ID,
        event: "auth.unhandled_error",
        error: { name: "EnvValidationError" },
        msg: "Unhandled authentication error",
      });

      const output = allOutput();
      expect(output).not.toContain(MARKER);
      expect(output).not.toContain("Invalid auth environment");
      expect(output).not.toContain("\n    at ");
      expect(output).not.toContain("⨯");
      expect(lines.some((line) => "stack" in line || "err" in line)).toBe(false);
    },
  );
});
