export const UTC_POSTGRES_OPTIONS = "-c timezone=UTC";

/** Set the session time zone at connection startup. Keep the other URL parameters. */
export function withUtcDatabaseUrl(connectionString: string): string {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    // The URL parser error can contain credentials.
    throw new Error("Invalid PostgreSQL connection URL.");
  }
  const options = url.searchParams.get("options");
  url.searchParams.set(
    "options",
    options ? `${options} ${UTC_POSTGRES_OPTIONS}` : UTC_POSTGRES_OPTIONS,
  );
  return url.toString();
}
