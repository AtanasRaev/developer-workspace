export default function Loading() {
  return (
    <main id="main-content" tabIndex={-1}>
      <h1 className="text-2xl font-semibold">GitHub</h1>
      <p className="hidden [@media(scripting:none)]:block">Enable JavaScript to use GitHub.</p>
      <p role="status" className="text-sm text-muted-foreground [@media(scripting:none)]:hidden">
        Loading…
      </p>
    </main>
  );
}
