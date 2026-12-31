export const GITHUB_DESTINATION = "application/vnd.devaxis.github-destination+json";

// A browser fetch cannot read Location on a manual redirect. Let the signed-in page
// open the checked URL itself, without forwarding its request headers to GitHub.
export function githubDestination(request: Request, location: string) {
  if (request.headers.get("accept") === GITHUB_DESTINATION) {
    return Response.json({ data: { location } }, { headers: { "content-type": GITHUB_DESTINATION } });
  }
  return new Response(null, {
    status: 303,
    headers: { location, "referrer-policy": "no-referrer" },
  });
}
