import { NotFoundTitle } from "@/components/not-found-title";
export default function PageNotFound() {
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-4">
      <NotFoundTitle />
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p>This page does not exist.</p>
      <a href="/app" className="w-fit underline">
        Back to overview
      </a>
    </main>
  );
}
