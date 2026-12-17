import Link from "next/link";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";

interface AuthPageProps {
  title: string;
  description: string;
  signedIn: boolean;
  footer: ReactNode;
  children: ReactNode;
}

/** The layout of the sign-in and sign-up pages. A signed-in user gets a link, not a redirect. */
export function AuthPage({ title, description, signedIn, footer, children }: AuthPageProps) {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10"
    >
      <Link href="/" className="text-sm font-medium text-muted-foreground hover:text-foreground">
        Developer Workspace
      </Link>
      <Card>
        <CardHeader>
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {signedIn ? (
            <div className="grid gap-3">
              <p className="text-sm">You are signed in.</p>
              <Link href="/app" className={buttonVariants({ size: "lg" })}>
                Go to app
              </Link>
            </div>
          ) : (
            children
          )}
        </CardContent>
      </Card>
      {signedIn ? null : <p className="text-center text-sm text-muted-foreground">{footer}</p>}
    </main>
  );
}
