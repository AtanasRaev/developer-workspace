export function applyHsts(requestHeaders: Headers, responseHeaders: Headers): void {
  // Next.js can derive the request URL from forwarded headers. Trust the public scheme
  // only on Vercel or when the operator has configured a trusted reverse proxy.
  const hops = process.env.TRUSTED_PROXY_HOPS ?? "0";
  const trustedProxy =
    process.env.VERCEL === "1" || (/^[1-9]\d*$/.test(hops) && Number.isSafeInteger(Number(hops)));
  if (
    process.env.NODE_ENV === "production" &&
    trustedProxy &&
    requestHeaders.get("x-forwarded-proto") === "https"
  ) {
    responseHeaders.set("Strict-Transport-Security", "max-age=31536000");
  }
}
