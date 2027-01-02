import { PageHead } from "@/components/app/shell/page-head";
import { NotFoundTitle } from "@/components/not-found-title";
export default function PageNotFound() {
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-4">
      <NotFoundTitle />
      <PageHead title="Page not found" simple />
      <p>This page does not exist.</p>
    </main>
  );
}
