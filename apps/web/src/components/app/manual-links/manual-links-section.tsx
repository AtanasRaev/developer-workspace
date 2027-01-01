"use client";

import { confirmDiscard } from "../work-history/use-leave-warning";
import { useHydrated } from "@/components/app/use-hydrated";
import type { ManualLinkItem } from "@devws/contracts";
import {
  MANUAL_LINK_LABEL_MAX_LENGTH,
  MANUAL_LINK_LIMIT,
  MANUAL_LINK_URL_MAX_LENGTH,
  ManualLinkId,
  ManualLinkLabel,
  ManualLinkRevision,
  PullRequestLinkUrl,
  RepositoryLinkUrl,
} from "@devws/contracts/manual-link-values";
import { useRouter } from "next/navigation";
import {
  useLayoutEffect,
  useEffectEvent,
  type ReactNode,
  type FormEvent,
  lazy,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "../resource-mutation";

import { ChangeDialog as RemoveDialog } from "../projects/change-dialog";
import type { Change } from "../github/change-dialog";

const ChangeDialog = lazy(() => import("../github/change-dialog"));

const COPY = {
  repository: {
    heading: "Repository links",
    empty: "No repository links.",
    hint: "Use https://github.com/OWNER/REPO.",
    invalid: "Enter a valid GitHub repository URL.",
  },
  pullRequest: {
    heading: "Pull requests",
    empty: "No pull-request links.",
    hint: "Use https://github.com/OWNER/REPO/pull/NUMBER.",
    invalid: "Enter a valid GitHub pull-request URL.",
  },
};

type Selection = { mode: "edit" | "remove"; link: ManualLinkItem };
type CreateAttempt = { url: string; label: string | null; creationKey: string };

export function ManualLinksSection({
  kind,
  links,
  archived,
  taskArchived,
  pagePath,
  apiPath,
  beforeChange,
  afterChange,
  refreshPage,
  onDraft,
  busy = false,
  removal,
}: {
  kind: keyof typeof COPY;
  links: ManualLinkItem[];
  archived: boolean;
  taskArchived?: boolean;
  pagePath: string;
  apiPath: string;
  beforeChange?: () => Promise<boolean>;
  afterChange?: () => void;
  refreshPage?: (saved?: ManualLinkItem | string) => void;
  onDraft?: (dirty: boolean | "unknown") => void;
  busy?: boolean;
  removal?: {
    link?: ManualLinkItem;
    feedback: ReactNode;
    ask: (link: ManualLinkItem) => void;
    dismiss: () => void;
  };
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const sectionId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const attempt = useRef<CreateAttempt | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [invalidField, setInvalidField] = useState<"url" | "label">();
  const [retryAdd, setRetryAdd] = useState(false);
  const [change, setChange] = useState<Change>();
  const result = useRef<HTMLParagraphElement>(null);
  const [notice, setNotice] = useState("");
  const repository = kind === "repository";
  useEffect(() => {
    if (notice && repository) result.current?.focus();
  }, [notice, repository]);
  const { issue, setIssue, pending, blocked, refresh, submit } = useApiMutation(
    (data) => {
      const item = data as ManualLinkItem;
      ManualLinkId.parse(item.id);
      ManualLinkRevision.parse(item.revision);
      return item;
    },
    repository ? { timeout: 30_000 } : {},
  );
  const router = useRouter();
  const writing = useRef<AbortController | null>(null);
  const restore = useEffectEvent((event: PageTransitionEvent) => {
    if (event.persisted && writing.current) {
      writing.current.abort();
      reload();
    }
  });
  useLayoutEffect(() => {
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pageshow", restore);
      if (writing.current) {
        writing.current.abort();
        if (!repository) router.refresh();
      }
    };
  }, [router, repository]);
  const copy = COPY[kind];
  const edit = selection?.mode === "edit" ? selection.link : undefined;
  const remove = removal?.link ?? (selection?.mode === "remove" ? selection.link : undefined);
  const feedback = useMemo(() => {
    if (!issue || !repository) return issue;
    const subject = remove?.url ?? selection?.link.url ?? "Repository link";
    return { ...issue, message: subject + ". " + issue.message };
  }, [issue, repository, selection, remove]);
  const [checking, setChecking] = useState(false);
  const locked =
    !useHydrated() ||
    checking ||
    !!change ||
    pending ||
    blocked ||
    ((selection !== null || !!remove) && issue?.kind === "unknown");
  const cannotSubmit = locked || busy;
  const cannotSelect = cannotSubmit || selection !== null || retryAdd;
  const alertId = `${sectionId}-alert`;
  const hintId = `${sectionId}-hint`;

  useEffect(() => {
    if (edit) formRef.current?.querySelector<HTMLInputElement>('input[name="url"]')?.focus();
    if (remove) cancelRef.current?.focus();
  }, [edit, remove]);

  const [dirty, setDirty] = useState(false);
  function mark(value: boolean) {
    setDirty(value);
    onDraft?.(value);
  }
  function discard() {
    if (
      !dirty ||
      confirmDiscard(
        retryAdd || issue?.kind === "unknown",
        "Discard your changes to the repository link?",
      )
    ) {
      mark(false);
      return true;
    }
    return false;
  }
  function clearFields() {
    mark(false);
    if (removal?.link) removal.dismiss();
    attempt.current = null;
    setRetryAdd(false);
    setInvalidField(undefined);
    formRef.current?.reset();
  }

  function reload() {
    if (!discard()) return;
    clearFields();
    setSelection(null);
    setNotice("");
    headingRef.current?.focus();
    setIssue(null);
    (refreshPage ?? refresh)();
  }

  function complete(message: string, saved: ManualLinkItem | string) {
    clearFields();
    setSelection(null);
    setNotice(message);
    if (!repository) headingRef.current?.focus();
    if (refreshPage) refreshPage(saved);
    else refresh();
  }

  function cancel() {
    if (!discard()) return;
    if (removal?.link) removal.dismiss();
    setIssue(null);
    setInvalidField(undefined);
    setSelection(null);
    if (removal?.link) requestAnimationFrame(() => headingRef.current?.focus());
    else headingRef.current?.focus();
  }

  function select(mode: Selection["mode"], link: ManualLinkItem) {
    if (!discard()) return;
    setIssue(null);
    setInvalidField(undefined);
    setNotice("");
    if (mode === "remove" && removal) return removal.ask(link);
    setSelection({ mode, link });
  }

  function describeIssue(_status: number, code: string | undefined) {
    switch (code) {
      case "link_duplicate":
        setInvalidField("url");
        return "This URL is already saved here.";
      case "link_archived":
        return { kind: "conflict" as const, message: "The project is archived. Reload links." };
      case "link_limit":
        return {
          kind: "conflict" as const,
          message: `The limit is ${MANUAL_LINK_LIMIT} links. Reload links to see the saved list.`,
        };
      case "link_create_removed":
        return {
          kind: "conflict" as const,
          message: "This request already added a link that was later removed. Reload links.",
        };
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((removal?.link ? locked : cannotSubmit) || writing.current) return;
    setNotice("");
    setInvalidField(undefined);

    if (remove && kind === "pullRequest") {
      setChange({
        path: apiPath + "/" + remove.id,
        method: "DELETE",
        body: { revision: remove.revision },
        description: remove.url,
        validate(data) {
          ManualLinkId.parse(data.id);
          ManualLinkRevision.parse(data.revision);
        },
      });
      return;
    }
    const controller = new AbortController();
    writing.current = controller;
    try {
      const form = event.currentTarget;
      if (beforeChange) {
        setChecking(true);
        if (!(await beforeChange())) return;
      }
      try {
        if (!controller.signal.aborted) await saveLink(form, controller.signal);
      } finally {
        afterChange?.();
      }
    } finally {
      setChecking(false);
      writing.current = null;
    }
  }

  async function saveLink(form: HTMLFormElement, signal: AbortSignal) {
    if (remove) {
      const outcome = await submit(
        "DELETE",
        `${apiPath}/${remove.id}`,
        { revision: remove.revision },
        "The link or project changed. Reload links.",
        (item) => complete(beforeChange ? "Link removed. " + remove.url : "Link removed.", item.id),
        describeIssue,
        signal,
      );
      showSelectedIssue(outcome);
      return;
    }

    if (!edit && attempt.current) {
      await add(attempt.current, signal);
      return;
    }
    const urlSchema = kind === "repository" ? RepositoryLinkUrl : PullRequestLinkUrl;
    const url = urlSchema.safeParse(
      form.querySelector<HTMLInputElement>('input[name="url"]')?.value,
    );
    if (!url.success) {
      setInvalidField("url");
      setIssue({ kind: "invalid", message: copy.invalid });
      return;
    }
    const label = ManualLinkLabel.safeParse(
      form.querySelector<HTMLInputElement>('input[name="label"]')?.value,
    );
    if (!label.success) {
      setInvalidField("label");
      setIssue({ kind: "invalid", message: "Enter a valid label." });
      return;
    }
    if (!edit) {
      attempt.current = { url: url.data, label: label.data, creationKey: crypto.randomUUID() };
      await add(attempt.current, signal);
      return;
    }
    const outcome = await submit(
      "PATCH",
      `${apiPath}/${edit.id}`,
      { url: url.data, label: label.data, revision: edit.revision },
      "The link or project changed. Reload links.",
      (item) => complete(beforeChange ? "Link saved. " + url.data : "Link saved.", item),
      describeIssue,
      signal,
    );
    showSelectedIssue(outcome);
  }

  function showSelectedIssue(outcome: NonNullable<typeof issue>["kind"] | undefined) {
    if (outcome) refreshPage?.();
    if (outcome === "unknown") {
      if (dirty) onDraft?.("unknown");
      setIssue({
        kind: "unknown",
        message: "The server did not confirm the change. Reload links to check the result.",
      });
    }
    if (outcome === "rejected") {
      setIssue({ kind: "conflict", message: "The link is unavailable. Reload links." });
    }
  }

  async function add(payload: CreateAttempt, signal: AbortSignal) {
    const outcome = await submit(
      "POST",
      apiPath,
      payload,
      "The request or project changed. Reload links to check the result.",
      (item) => complete(beforeChange ? "Link added. " + payload.url : "Link added.", item),
      describeIssue,
      signal,
    );
    if (outcome) refreshPage?.();
    if (outcome === "unknown") {
      if (dirty) onDraft?.("unknown");
      setRetryAdd(true);
    }
    if (outcome === "invalid" || outcome === "rejected") {
      if (retryAdd) {
        setIssue({
          kind: "conflict",
          message:
            "The server did not confirm the first request. Reload links to check the result.",
        });
      } else {
        attempt.current = null;
      }
    }
  }

  const message = (
    <MutationFeedback
      issue={feedback}
      reloadLabel="Reload links"
      onReload={reload}
      pending={pending || checking || (!removal?.link && busy)}
      alertId={alertId}
      reloadOnUnknown
    />
  );
  return (
    <section aria-labelledby={`${sectionId}-heading`} className="grid min-w-0 gap-3">
      <h2 id={`${sectionId}-heading`} ref={headingRef} tabIndex={-1} className="font-semibold">
        {copy.heading}
      </h2>
      {links.length ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {links.map((link) => {
            const linkId = `${sectionId}-${link.id}`;
            return (
              <li key={link.id} className="grid min-w-0 gap-2 px-4 py-3 text-sm">
                <a
                  id={linkId}
                  href={link.url}
                  referrerPolicy="no-referrer"
                  className="w-fit max-w-full wrap-anywhere underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring"
                >
                  {link.label ? <bdi className="block font-medium">{link.label}</bdi> : null}
                  {link.url}
                </a>
                {archived ? null : (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      aria-describedby={linkId}
                      disabled={cannotSelect}
                      onClick={(e) => e.detail < 2 && select("edit", link)}
                    >
                      Edit link
                    </Button>
                    <Button
                      variant="outline"
                      aria-describedby={linkId}
                      disabled={cannotSelect}
                      onClick={(e) => e.detail < 2 && select("remove", link)}
                    >
                      Remove link
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{copy.empty}</p>
      )}
      <p
        ref={result}
        tabIndex={-1}
        role={removal?.link ? undefined : "status"}
        className={notice ? "text-sm wrap-anywhere" : "sr-only"}
      >
        {notice}
      </p>
      {archived ? (
        <p className="text-sm text-muted-foreground">
          {taskArchived
            ? "Links on an archived task are read-only."
            : "Links in an archived project are read-only."}
        </p>
      ) : (
        <>
          <noscript>
            <p className="text-sm">{SAVE_NO_SCRIPT}</p>
          </noscript>
          {removal?.link ? (
            <RemoveDialog
              modal={modal}
              title="Remove repository link?"
              label="Confirm remove"
              dismiss={cancel}
              submit={save}
              pending={pending || checking}
              disabled={locked}
            >
              <p>Remove this link? {removal.link.url}</p>
              {removal.feedback}
              {message}
            </RemoveDialog>
          ) : (
            message
          )}
          {removal?.link ? null : selection ||
            retryAdd ||
            (repository && dirty) ||
            links.length < MANUAL_LINK_LIMIT ? (
            <form
              key={selection ? `${selection.mode}/${selection.link.id}` : "add"}
              ref={formRef}
              method="post"
              action={pagePath}
              noValidate
              aria-busy={pending}
              onChange={
                onDraft
                  ? (event) => {
                      const data = new FormData(event.currentTarget);
                      mark(
                        data.get("url") !== (edit?.url ?? "") ||
                          data.get("label") !== (edit?.label ?? ""),
                      );
                    }
                  : undefined
              }
              onSubmit={save}
              className="grid min-w-0 gap-3 rounded-lg border border-border p-4"
            >
              {remove ? (
                <p className="text-sm wrap-anywhere">Remove this link? {remove.url}</p>
              ) : (
                <fieldset disabled={locked || retryAdd} className="grid min-w-0 gap-3">
                  <div className="grid min-w-0 gap-2">
                    <Label htmlFor={`${sectionId}-url`}>GitHub URL</Label>
                    <Input
                      id={`${sectionId}-url`}
                      name="url"
                      inputMode="url"
                      autoComplete="off"
                      defaultValue={edit?.url}
                      maxLength={MANUAL_LINK_URL_MAX_LENGTH}
                      required
                      aria-invalid={invalidField === "url" || undefined}
                      aria-describedby={invalidField === "url" ? `${hintId} ${alertId}` : hintId}
                    />
                    <p id={hintId} className="text-sm wrap-anywhere text-muted-foreground">
                      {copy.hint}
                    </p>
                  </div>
                  <div className="grid min-w-0 gap-2">
                    <Label htmlFor={`${sectionId}-label`}>Label (optional)</Label>
                    <Input
                      id={`${sectionId}-label`}
                      name="label"
                      autoComplete="off"
                      defaultValue={edit?.label ?? ""}
                      maxLength={MANUAL_LINK_LABEL_MAX_LENGTH}
                      aria-invalid={invalidField === "label" || undefined}
                      aria-describedby={invalidField === "label" ? alertId : undefined}
                    />
                  </div>
                </fieldset>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  onClick={(e) => {
                    if (e.detail > 1) e.preventDefault();
                  }}
                  disabled={cannotSubmit}
                >
                  {pending
                    ? "Saving…"
                    : remove
                      ? "Confirm remove"
                      : edit
                        ? "Save link"
                        : retryAdd
                          ? "Retry add"
                          : "Add link"}
                </Button>
                {selection ? (
                  <Button
                    ref={cancelRef}
                    variant="outline"
                    disabled={cannotSubmit}
                    onClick={cancel}
                  >
                    Cancel
                  </Button>
                ) : null}
              </div>
            </form>
          ) : (
            <p className="text-sm text-muted-foreground">
              The limit is {MANUAL_LINK_LIMIT} links. Remove a link before you add another.
            </p>
          )}
        </>
      )}
      {change && (
        <Suspense fallback={<p role="status">Opening…</p>}>
          <ChangeDialog
            change={change}
            close={() => {
              setChange(undefined);
              reload();
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
