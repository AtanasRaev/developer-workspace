import { CONNECTION_CHANGED, snapshots } from "./connection-status";
import { EXPECTED_USER_ID_HEADER } from "./expected-user";

export const ACCOUNT_CHANGED = "devaxis:account-changed";
const me = "/api/v1/me";
let returning: Promise<Response> | undefined;

// Share only the automatic reads started by this return. The frame owns the
// request. Canceling a page read cannot cancel the frame's check.
export function checkOnReturn(paired?: Promise<Response>) {
  returning = undefined;
  const check = paired ?? apiFetch(me, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  returning = check;
  setTimeout(() => {
    if (returning === check) returning = undefined;
  }, 0);
  return check;
}

// Only automatic operations that must wait for an action use this copy.
export function returnCheck() {
  return returning;
}

export function withReturnCheck<T>(check: Promise<Response> | undefined, start: () => T) {
  const previous = returning;
  returning = check;
  try {
    return start();
  } finally {
    returning = previous;
  }
}

/** Use the account of the signed-in layout, even if another tab replaced the cookie. */
export async function apiFetch(path: string, init?: RequestInit) {
  const marker = document.getElementById("page-account");
  const account = marker?.dataset.userId;
  if (!account) return Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 });
  if (returning && path === me && !init?.method) return (await returning).clone();
  const headers = new Headers(init?.headers);
  headers.set(EXPECTED_USER_ID_HEADER, account);
  const response = await fetch(path, { ...init, headers });
  if (
    response.ok &&
    init?.method &&
    ["POST", "PATCH", "DELETE"].includes(init.method) &&
    /^\/api\/v1\/workspaces\/[^/]+\/(?:herdr-devices(?:\/[^/]+)?|projects\/[^/]+\/github-repository(?:\/flow)?)$/.test(
      path,
    )
  ) {
    snapshots.delete(marker);
    marker.dispatchEvent(new Event(CONNECTION_CHANGED));
  }
  if (response.status === 401) {
    const body = await response
      .clone()
      .json()
      .catch(() => null);
    if (body?.error?.details?.[0]?.code === "account_changed")
      window.dispatchEvent(new Event(ACCOUNT_CHANGED));
  }
  return response;
}

// A client navigation can reuse the layout. Check the actual server response
// before the router can store it or render a child of that layout.
export function guardNavigation(account: string, deny: () => void) {
  const send = window.fetch;
  window.fetch = async (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    if (headers.get("rsc") !== "1") return send(input, init);
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin || !/^\/(app|admin)(\/|$)/.test(url.pathname))
      return send(input, init);
    headers.set(EXPECTED_USER_ID_HEADER, account);
    const response = await send(input, { ...init, headers });
    if (response.headers.get("x-account-changed")) {
      deny();
      // The document is leaving. Do not start the router's fallback navigation.
      return new Promise<Response>(() => {});
    }
    return response;
  };
  return () => {
    window.fetch = send;
  };
}
