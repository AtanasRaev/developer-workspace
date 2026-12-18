/** Headers for an API operation with an announced deprecation and sunset date. */
export function deprecationHeaders(deprecatedAt: Date, sunsetAt: Date): Headers {
  const deprecatedSeconds = Math.floor(deprecatedAt.getTime() / 1000);
  const sunsetSeconds = Math.floor(sunsetAt.getTime() / 1000);
  if (
    !Number.isFinite(deprecatedSeconds) ||
    !Number.isFinite(sunsetSeconds) ||
    sunsetAt.getUTCFullYear() < 0 ||
    sunsetAt.getUTCFullYear() > 9999 ||
    sunsetAt.getTime() < deprecatedAt.getTime()
  ) {
    throw new RangeError("Invalid API deprecation or sunset date.");
  }
  return new Headers({
    Deprecation: `@${deprecatedSeconds}`,
    Sunset: sunsetAt.toUTCString(),
  });
}
