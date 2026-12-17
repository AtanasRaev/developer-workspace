"use client";

import type { GitHubRepositoryState, GitHubRepositoryWrite } from "@devws/contracts";
import { githubRepositoryUrl } from "@devws/contracts/github-repository-values";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { GitHubBranches } from "./github-branches";
import { GitHubCommits } from "./github-commits";
import { GitHubIssues } from "./github-issues";
import { GitHubPullRequests } from "./github-pull-requests";

const utcTime = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export function GitHubRepository({
  apiPath,
  state,
}: {
  apiPath: string;
  state: GitHubRepositoryState;
}) {
  const router = useRouter();
  const [preview, setPreview] = useState<{ name: string; confirmation: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [refreshing, refresh] = useTransition();
  const [error, setError] = useState("");
  const alert = useRef<HTMLParagraphElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const review = useRef<HTMLButtonElement>(null);
  const restoringFocus = useRef(false);
  const busy = pending || refreshing;

  useEffect(() => {
    if (error) alert.current?.focus();
    else if (preview && !busy) confirm.current?.focus();
    else if (restoringFocus.current) {
      restoringFocus.current = false;
      review.current?.focus();
    }
  }, [busy, error, preview]);

  async function change(input: GitHubRepositoryWrite) {
    setPending(true);
    setError("");
    setPreview(null);
    try {
      const result = await fetch(apiPath, {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
        body: JSON.stringify(input),
      });
      if (result.ok) {
        if (input.action === "preview") {
          const { data } = await result.json();
          if (
            typeof data?.preview?.name !== "string" ||
            typeof data.preview.confirmation !== "string"
          )
            throw new Error();
          setPreview(data.preview);
        } else {
          await result.body?.cancel();
          refresh(() => router.refresh());
        }
      } else {
        const payload = await result.json().catch(() => null);
        const reason = payload?.error?.details?.[0]?.code;
        if (result.status === 503) {
          setError("GitHub verification is temporarily unavailable. Try again later.");
        } else if (reason === "github_access_lost") {
          setError("GitHub did not confirm access to the selected repository.");
        } else if (reason === "github_repository_already_connected") {
          setError("This repository is already connected to another project in this workspace.");
        } else {
          setError(
            "The connection could not change. Check the current connection before you try again.",
          );
          refresh(() => router.refresh());
        }
      }
    } catch {
      setError(
        "The server did not confirm the action. Check the current connection before you try again.",
      );
      refresh(() => router.refresh());
    } finally {
      setPending(false);
    }
  }

  if (!state.canVerify && state.status === "disconnected") return null;
  const url = state.status === "verified" ? githubRepositoryUrl(state.name, state.url) : null;

  return (
    <section aria-labelledby="github-repository" aria-busy={busy} className="grid gap-3">
      <h2 id="github-repository" className="font-semibold">
        GitHub App repository
      </h2>
      {url ? (
        <a
          href={url}
          rel="noreferrer"
          className="w-fit text-sm wrap-anywhere underline underline-offset-4"
        >
          {state.name}
        </a>
      ) : state.name ? (
        <p className="text-sm wrap-anywhere">{state.name}</p>
      ) : null}
      {state.status === "access_lost" && <p className="text-sm">Repository access unavailable.</p>}
      {state.status === "binding_changed" && (
        <p className="text-sm">
          The configured installation changed or is unavailable. Disconnect before you connect
          again.
        </p>
      )}
      {state.verifiedAt && (
        <p className="text-sm text-muted-foreground">
          Last verified{" "}
          <time dateTime={state.verifiedAt}>{utcTime.format(new Date(state.verifiedAt))} UTC</time>
        </p>
      )}
      <noscript>
        <p className="text-sm">Enable JavaScript to manage the GitHub App connection.</p>
      </noscript>
      {error && (
        <p ref={alert} role="alert" tabIndex={-1} className="text-sm">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm">
          Updating the GitHub connection…
        </p>
      )}
      {preview && <p className="text-sm wrap-anywhere">Connect {preview.name} to this project?</p>}
      <div className="flex flex-wrap gap-2">
        {state.canVerify &&
          state.status === "disconnected" &&
          (preview ? (
            <>
              <Button
                ref={confirm}
                type="button"
                disabled={busy}
                onClick={() =>
                  void change({
                    action: "connect",
                    revision: state.revision,
                    confirmation: preview.confirmation,
                  })
                }
              >
                Connect repository
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  restoringFocus.current = true;
                  setPreview(null);
                }}
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button
              ref={review}
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void change({ action: "preview", revision: state.revision })}
            >
              Review repository
            </Button>
          ))}
        {state.status !== "disconnected" && (
          <>
            {state.canVerify && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void change({ action: "check", revision: state.revision })}
              >
                Check access
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void change({ action: "disconnect", revision: state.revision })}
            >
              Disconnect
            </Button>
          </>
        )}
      </div>
      {state.status !== "disconnected" && (
        <p className="text-sm text-muted-foreground">
          Disconnect removes this project connection. Remove the installation in GitHub to withdraw
          access there.
        </p>
      )}
      {state.canVerify && url && !busy && (
        <div key={state.revision} className="grid min-w-0 gap-4">
          <GitHubPullRequests apiPath={apiPath} revision={state.revision} />
          <GitHubBranches apiPath={apiPath} revision={state.revision} />
          <GitHubCommits apiPath={apiPath} revision={state.revision} />
          <GitHubIssues apiPath={apiPath} revision={state.revision} />
        </div>
      )}
    </section>
  );
}
