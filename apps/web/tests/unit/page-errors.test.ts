import { notFound, redirect } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProjectPage } from "@/app/(app)/app/workspaces/[workspaceId]/projects/page-data";
import { ApiError } from "@/lib/api/errors";
import { PAGE_FAILURE_MESSAGE, toPageFailure, withPageErrors } from "@/lib/page-errors";
import { type CapturedLogs, captureLogs, withoutTime } from "../setup/logs";

const HOST = "db-host.internal.example:5432";

class PrismaClientInitializationError extends Error {
  override name = "PrismaClientInitializationError";
  readonly errorCode = "P1001";
  readonly code = "P1001";
}

let logs: CapturedLogs;

beforeEach(() => {
  logs = captureLogs();
});

afterEach(() => {
  logs.restore();
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

it("redirects to sign-in without logging when the project read loses its session", async () => {
  await expect(
    loadProjectPage(async () => {
      throw new ApiError("UNAUTHENTICATED");
    }),
  ).rejects.toMatchObject({ digest: expect.stringContaining(";/sign-in;") });
  expect(logs.lines()).toHaveLength(0);
});

it("returns the 404 signal without logging when the project read is forbidden", async () => {
  await expect(
    loadProjectPage(async () => {
      throw new ApiError("FORBIDDEN");
    }),
  ).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  expect(logs.lines()).toHaveLength(0);
});

describe("withPageErrors", () => {
  it("returns the result of the load function", async () => {
    await expect(withPageErrors(async () => 42)).resolves.toBe(42);
    expect(logs.lines()).toHaveLength(0);
  });

  it("logs { name, code } only and throws a generic error without a cause", async () => {
    const cause = new Error(`connect ECONNREFUSED ${HOST}`);
    const original = new PrismaClientInitializationError(`Can't reach database server at ${HOST}`, {
      cause,
    });

    const thrown = await rejection(withPageErrors(() => Promise.reject(original)));

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBe(original);
    expect((thrown as Error).message).toBe(PAGE_FAILURE_MESSAGE);
    expect((thrown as Error).cause).toBeUndefined();
    expect(Object.keys(thrown as Error)).toEqual([]);

    const lines = logs.lines();
    expect(lines).toHaveLength(1);
    expect(withoutTime(lines[0]!)).toEqual({
      level: "error",
      event: "page.unhandled_error",
      error: { name: "PrismaClientInitializationError", code: "P1001" },
      msg: "Page request failed",
    });
    const text = logs.text();
    expect(text).not.toContain(HOST);
    expect(text).not.toContain("Can't reach");
    expect(text).not.toContain("ECONNREFUSED");
    expect(text).not.toContain("stack");
  });

  it("reduces a thrown non-Error value", async () => {
    const thrown = await rejection(withPageErrors(() => Promise.reject(`secret ${HOST}`)));
    expect((thrown as Error).message).toBe(PAGE_FAILURE_MESSAGE);
    expect(logs.lines()[0]?.error).toEqual({ name: "string" });
    expect(logs.text()).not.toContain(HOST);
  });

  it("rethrows redirect() without a change and does not log it", async () => {
    let original: unknown;
    const thrown = await rejection(
      withPageErrors(async () => {
        try {
          redirect("/sign-in");
        } catch (error) {
          original = error;
          throw error;
        }
      }),
    );
    expect(thrown).toBe(original);
    expect(String((thrown as { digest?: unknown }).digest)).toContain("NEXT_REDIRECT");
    expect(logs.lines()).toHaveLength(0);
  });

  it("rethrows notFound() without a change and does not log it", async () => {
    let original: unknown;
    const thrown = await rejection(
      withPageErrors(async () => {
        try {
          notFound();
        } catch (error) {
          original = error;
          throw error;
        }
      }),
    );
    expect(thrown).toBe(original);
    expect(logs.lines()).toHaveLength(0);
  });
});

describe("toPageFailure", () => {
  it("returns a new generic error", () => {
    const failure = toPageFailure(new TypeError(`bad value ${HOST}`));
    expect(failure.message).toBe(PAGE_FAILURE_MESSAGE);
    expect(failure.cause).toBeUndefined();
    expect(logs.lines()[0]?.error).toEqual({ name: "TypeError" });
  });
});
