import { EXPECTED_USER_ID_HEADER } from "./expected-user";

/** Use the account of the signed-in layout, even if another tab replaced the cookie. */
export async function apiFetch(path: string, init?: RequestInit) {
  const account = document.getElementById("page-account")?.dataset.userId;
  if (!account)
    return Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 });
  const headers = new Headers(init?.headers);
  headers.set(EXPECTED_USER_ID_HEADER, account);
  return fetch(path, { ...init, headers });
}
