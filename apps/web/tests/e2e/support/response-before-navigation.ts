import type { Page, Route } from "@playwright/test";

// Navigation can remove the browser's copy of the response before the test reads it.
export async function responseBeforeNavigation(
  source: Route | { page: Page; path: string; send: () => Promise<void> },
) {
  let route: Route;
  if ("page" in source) {
    let receive!: (route: Route) => void;
    const pending = new Promise<Route>((resolve) => {
      receive = resolve;
    });
    await source.page.route(source.path, receive, { times: 1 });
    await source.send();
    route = await pending;
  } else route = source;

  const response = await route.fetch({ maxRedirects: 0 });
  const result = { status: response.status(), body: await response.json() };
  await route.fulfill({ response });
  return result;
}
