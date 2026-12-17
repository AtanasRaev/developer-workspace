import type { Metadata } from "next";

export const metadata: Metadata = { title: "Beta notice · Developer Workspace" };

export default function BetaNoticePage() {
  return (
    <main id="main-content" tabIndex={-1} className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-8">
      <h1 className="text-2xl font-semibold">Beta notice</h1>
      <p>
        Developer Workspace is available for beta testing. Features can change, and you can find
        errors as you use the app.
      </p>
      <p>
        Sign in and select <strong>Send feedback</strong> in the app header to report an error or
        share an idea. You can see the status in <strong>My feedback</strong> in Account settings.
      </p>
      <p>
        Platform admins use your message and account details to review feedback. The app saves its
        version with your submission. You can clear <strong>Include current page path</strong>{" "}
        before you send your message. If selected, the app saves the path without the query string
        or fragment. Keep passwords and other private data out of your message.
      </p>
      <p>
        The app keeps feedback until the account is deleted. You can download your submissions in
        your personal export.
      </p>
      <a href="/app" className="w-fit underline underline-offset-4">
        Open Developer Workspace
      </a>
    </main>
  );
}
