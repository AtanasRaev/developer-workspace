import type { Metadata } from "next";
import { AuthPage } from "@/components/auth/auth-page";

export const metadata: Metadata = { title: "Beta notice · DevAxis" };

export default function BetaNoticePage() {
  return (
    <AuthPage
      variant="article"
      title="Beta notice"
      description="DevAxis is in beta. Features can change. You might find errors."
    >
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
      <a href="/app" className="auth-link">
        Open DevAxis
      </a>
    </AuthPage>
  );
}
