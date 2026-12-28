export async function workspaceDenied(response: Response) {
  if (response.status === 401) return true;
  if (response.status !== 403 && response.status !== 404) return false;
  const body = await response.json().catch(() => null);
  return body?.error?.code === (response.status === 403 ? "FORBIDDEN" : "WORKSPACE_NOT_FOUND");
}
