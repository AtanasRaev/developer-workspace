import "server-only";
import { ApiError } from "@/lib/api/errors";
import { getAuthEnv } from "@/lib/env/server";

const MAX_BODY_BYTES = 4096;

export function assertMutationOrigin(request: Request): void {
  if (request.headers.get("origin") !== getAuthEnv().BETTER_AUTH_URL) {
    throw new ApiError("FORBIDDEN");
  }
}

/** Reads a bounded UTF-8 JSON body. Check authentication and origin before calling it. */
export async function readMutationBody(
  request: Request,
  maxBodyBytes = MAX_BODY_BYTES,
): Promise<unknown> {
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw invalidBody("unsupported_media_type");
  }
  const bytes = await readBodyBytes(request, maxBodyBytes);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalidBody("invalid_json");
  }
}

export async function readBodyBytes(
  request: Request,
  maxBodyBytes: number,
  timeoutMs?: number,
): Promise<Uint8Array> {
  if (!request.body) {
    throw invalidBody("invalid_json");
  }

  const reader = request.body.getReader();
  let timedOut = false;
  const timeout =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          void reader.cancel().catch(() => undefined);
        }, timeoutMs);
  const bytes = new Uint8Array(maxBodyBytes);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > maxBodyBytes - length) {
        void reader.cancel().catch(() => undefined);
        throw invalidBody("body_too_large");
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    if (timedOut) throw invalidBody("body_timeout");
    return bytes.subarray(0, length);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw invalidBody("invalid_json");
  } finally {
    clearTimeout(timeout);
    reader.releaseLock();
  }
}

function invalidBody(code: string): ApiError {
  return new ApiError("VALIDATION_ERROR", { details: [{ path: [], code }] });
}
