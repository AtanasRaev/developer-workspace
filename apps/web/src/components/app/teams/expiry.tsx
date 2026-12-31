export function Expiry({ value, zone }: { value: string; zone: string }) {
  const format = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: zone,
  });
  return (
    <>
      Expires{" "}
      <time dateTime={value}>
        {format.format(new Date(value))} {zone}
      </time>
    </>
  );
}
