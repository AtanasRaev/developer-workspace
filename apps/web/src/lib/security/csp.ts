/**
 * Content Security Policy for the HTML pages. `proxy.ts` sends it with a new nonce for each
 * request. Next.js reads the nonce from the request header and adds it to its own scripts and
 * styles (Next.js guide "Content Security Policy").
 *
 * `script-src` has no `'strict-dynamic'`: with it, a script element that page code adds at run time
 * would run without a nonce. Next.js loads its chunks from `/_next/static`, which `'self'` allows.
 *
 * This module has no server-only imports, so the proxy and the unit tests can use it.
 */

export interface CspOptions {
  /** Development mode. React needs `'unsafe-eval'` in development only. */
  dev: boolean;
}

/** Returns a new random nonce: 16 bytes from the Web Crypto API, base64 encoded. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Returns the Content-Security-Policy header value for one request. */
export function buildCsp(nonce: string, { dev }: CspOptions): string {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  if (!dev) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}
