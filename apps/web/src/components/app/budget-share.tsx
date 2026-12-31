export function Share({ percent }: { percent?: string | null }) {
  if (percent == null) return "Unknown";
  return (
    <>
      {percent}%
      <svg
        aria-hidden="true"
        viewBox="0 0 100 6"
        preserveAspectRatio="none"
        className="mt-2 h-1.5 w-full rounded-full bg-muted"
      >
        <rect height="6" width={Math.min(100, Number(percent))} className="fill-primary" />
      </svg>
    </>
  );
}
