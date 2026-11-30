import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  getRequestContext,
  REQUEST_ID_HEADER,
  resolveRequestId,
  runWithRequestContext,
  setHeaderSafe,
  setRequestUserId,
  withRequestContext,
} from "@/lib/request-context";

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function headers(value?: string): Headers {
  const h = new Headers();
  if (value !== undefined) h.set(REQUEST_ID_HEADER, value);
  return h;
}

describe("resolveRequestId", () => {
  it("accepts a valid UUID and returns it in lowercase", () => {
    expect(resolveRequestId(headers("0189ABCD-0000-7000-8000-00000000000A"))).toBe(
      "0189abcd-0000-7000-8000-00000000000a",
    );
  });

  it.each([
    ["text", "abc"],
    ["a long value", "a".repeat(1024)],
    ["a UUID in braces", "{01890000-0000-7000-8000-000000000001}"],
    ["a UUID with extra text", "01890000-0000-7000-8000-000000000001 level=error"],
    ["an empty value", ""],
    ["a missing header", undefined],
  ])("makes a new UUIDv7 for %s", (_label, value) => {
    const id = resolveRequestId(headers(value));
    expect(id).toMatch(UUID_V7);
    if (value) expect(id).not.toBe(value.toLowerCase());
  });
});

describe("runWithRequestContext", () => {
  it("has no context outside a request", () => {
    expect(getRequestContext()).toBeUndefined();
    setRequestUserId("ignored");
    expect(getRequestContext()).toBeUndefined();
  });

  it("keeps 50 concurrent nested contexts apart", async () => {
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) => {
        const requestId = `01890000-0000-7000-8000-${String(i).padStart(12, "0")}`;
        return runWithRequestContext({ requestId }, async () => {
          await sleep(50 - i);
          setRequestUserId(`user-${i}`);
          const inner = await runWithRequestContext(
            { requestId: `${requestId}-inner` },
            async () => {
              await sleep(i % 7);
              return getRequestContext();
            },
          );
          await sleep(i % 5);
          return { i, requestId, outer: getRequestContext(), inner };
        });
      }),
    );
    for (const { i, requestId, outer, inner } of results) {
      expect(outer).toEqual({ requestId, userId: `user-${i}` });
      expect(inner).toEqual({ requestId: `${requestId}-inner` });
    }
  });
});

describe("setHeaderSafe", () => {
  it("sets a header on a normal response", () => {
    const res = new Response("x");
    expect(setHeaderSafe(res, "x-a", "1")).toBe(res);
    expect(res.headers.get("x-a")).toBe("1");
  });

  it("copies a response with immutable headers", async () => {
    const res = Response.redirect("http://localhost:3000/next", 302);
    const copy = setHeaderSafe(res, "x-a", "1");
    expect(copy.status).toBe(302);
    expect(copy.headers.get("location")).toBe("http://localhost:3000/next");
    expect(copy.headers.get("x-a")).toBe("1");
  });
});

describe("withRequestContext", () => {
  it("runs the handler in a context and returns the request ID header", async () => {
    let seen: string | undefined;
    const res = await withRequestContext(
      new Request("http://localhost:3000/x", { headers: headers() }),
      async () => {
        seen = getRequestContext()?.requestId;
        return new Response("ok");
      },
    );
    expect(seen).toMatch(UUID_V7);
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe(seen);
  });
});
