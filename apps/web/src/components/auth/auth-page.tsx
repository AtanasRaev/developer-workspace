import Link from "next/link";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

interface AuthPageProps {
  title: string;
  description: string;
  variant?: "form" | "home" | "article";
  signedIn?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}

export function AuthPage({
  title,
  description,
  variant = "form",
  signedIn,
  footer = (
    <Link href="/sign-in" className="auth-link">
      Back to sign in
    </Link>
  ),
  children,
}: AuthPageProps) {
  const home = variant === "home";
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className={cn(
        "mx-auto flex min-h-dvh w-full flex-col justify-center gap-6 px-4 py-8 wrap-anywhere",
        variant === "article" ? "max-w-2xl" : "max-w-md",
      )}
    >
      {!home && (
        <Link
          href="/"
          className="flex flex-wrap items-center justify-center gap-2 self-center text-[1.375rem] font-semibold tracking-[-0.04em]"
        >
          <Icon name="logo" className="size-8 text-primary" />
          DevAxis
        </Link>
      )}
      <Card className="gap-6 py-6 shadow-sm sm:py-8">
        <CardHeader className={cn("gap-2 sm:px-8", home && "justify-items-center text-center")}>
          <h1
            className={cn(
              "font-semibold tracking-tight",
              home ? "flex flex-wrap items-center justify-center gap-2 text-3xl" : "text-title",
            )}
          >
            {home && <Icon name="logo" className="size-10 text-primary" />}
            {title}
          </h1>
          <CardDescription className="leading-relaxed">
            {signedIn ? "You are signed in." : description}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm leading-relaxed sm:px-8">
          {signedIn ? (
            <Link href="/app" className={buttonVariants({ size: "lg" })}>
              Go to app
            </Link>
          ) : (
            children
          )}
        </CardContent>
      </Card>
      {footer && (!signedIn || home) && (
        <div className="text-center text-sm text-muted-foreground">{footer}</div>
      )}
    </main>
  );
}
