import type { Page } from "@playwright/test";
import { BASE_URL } from "./env";
import { SESSION_COOKIE } from "./fixtures";

// Playwright records API responses in traces and request headers in transport
// errors. Keep both sides of device authentication in the Node test process.
async function deviceRequest(
  path: string,
  expected: number,
  headers: Record<string, string>,
  body?: string,
) {
  const url = new URL(path, BASE_URL);
  if (url.origin !== BASE_URL || url.hostname !== "localhost" || url.username || url.password)
    throw new Error("Expected the loopback test server.");
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      redirect: "error",
      headers: { "content-type": "application/json", ...headers },
      body,
    });
    text = await response.text();
  } catch (error) {
    const code =
      error instanceof Error ? (error.cause as NodeJS.ErrnoException | undefined)?.code : undefined;
    throw new Error(
      "Device request failed: " +
        (code && /^(E[A-Z]+|UND_ERR_[A-Z_]+)$/.test(code) ? code : "NETWORK"),
    );
  }
  if (response.status !== expected)
    throw new Error("Unexpected device response: " + response.status);
  return { headers: new Headers(response.headers), text };
}

async function enroll(page: Page, path: string, body: string) {
  const session = (await page.context().cookies(BASE_URL)).find((c) => c.name === SESSION_COOKIE);
  if (!session || new URL(page.url()).origin !== BASE_URL)
    throw new Error("Expected a test session.");
  const { headers, text } = await deviceRequest(
    path,
    201,
    {
      origin: BASE_URL,
      cookie: session.name + "=" + session.value,
    },
    body,
  );
  try {
    const json = JSON.parse(text);
    const { id, credential } = json.data;
    if (typeof id !== "string" || typeof credential !== "string") throw new Error();
    return { headers, json, id, credential };
  } catch {
    throw new Error("Invalid device enrollment response.");
  }
}

export async function enrollDevice(page: Page, path: string, name?: string) {
  const { id, credential } = await enroll(page, path, JSON.stringify({ enroll: true, name }));
  return { id, credential };
}

export async function sendObservation(credential: string, data: unknown, expected = 204) {
  await deviceRequest(
    "/api/v1/herdr/intake",
    expected,
    { authorization: "Bearer " + credential },
    JSON.stringify(data),
  );
}

export async function checkDeviceListDenied(credential: string, path: string) {
  await deviceRequest(path, 401, { authorization: "Bearer " + credential });
}

export async function interceptEnrollment(page: Page, reply: "send" | "drop" = "send") {
  let credential = "";
  let marker = "";
  await page.route("**/herdr-devices", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    if (request.headers().origin !== BASE_URL) throw new Error("Expected the test origin.");
    const result = await enroll(page, request.url(), request.postData()!);
    credential = result.credential;
    marker = "herdr1." + result.id + "." + "A".repeat(43);
    result.json.data.credential = marker;
    if (reply === "drop") return route.abort();
    for (const header of ["content-length", "content-encoding", "transfer-encoding"])
      result.headers.delete(header);
    await route.fulfill({
      status: 201,
      headers: Object.fromEntries(result.headers),
      json: result.json,
    });
  });
  return () => ({ credential, marker });
}
