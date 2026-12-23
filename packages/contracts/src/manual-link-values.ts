import { z } from "zod";

// Keep this browser entry point free of object schemas, which probe for eval at construction.
export const MANUAL_LINK_LIMIT = 20;
export const MANUAL_LINK_URL_MAX_LENGTH = 512;
export const MANUAL_LINK_LABEL_MAX_LENGTH = 120;
export const MAX_MANUAL_LINK_REVISION = 2147483647;

const ownerPattern = "[a-zA-Z0-9]+(?:[-_][a-zA-Z0-9]+)*";
const repositoryPattern = "[a-zA-Z0-9._-]+";
const githubOrigin = "[hH][tT][tT][pP][sS]://[gG][iI][tT][hH][uU][bB]\\.[cC][oO][mM]";
const githubRepository = `^ *${githubOrigin}/${ownerPattern}/(${repositoryPattern})`;
// The final assertion requires the absolute end of the string, including after a line break.
const repositoryAddress = new RegExp(`${githubRepository}/? *(?![\\s\\S])`);
const pullRequestAddress = new RegExp(`${githubRepository}/pull/[1-9][0-9]*/? *(?![\\s\\S])`);

function isResourceAddress(value: string, pattern: RegExp): boolean {
  const repository = pattern.exec(value)?.[1];
  return repository !== undefined && repository !== "." && repository !== "..";
}

function canonicalGitHubAddress(value: string): string {
  return value.trim().replace(/\/$/, "").toLowerCase();
}

export const RepositoryLinkUrl = z
  .string()
  .max(MANUAL_LINK_URL_MAX_LENGTH)
  .refine((value) => isResourceAddress(value, repositoryAddress))
  .transform(canonicalGitHubAddress)
  .meta({ description: "An HTTPS GitHub.com repository address." });

export const PullRequestLinkUrl = z
  .string()
  .max(MANUAL_LINK_URL_MAX_LENGTH)
  .refine((value) => isResourceAddress(value, pullRequestAddress))
  .transform(canonicalGitHubAddress)
  .meta({ description: "An HTTPS GitHub.com pull-request address with a positive number." });

export const ManualLinkLabel = z
  .string()
  .refine((value) => value.length <= MANUAL_LINK_LABEL_MAX_LENGTH)
  .regex(/^(?: |[^\s\u0000-\u001F\u007F-\u009F\uD800-\uDFFF])*(?![\s\S])/u)
  .trim()
  .transform((value) => value || null)
  .meta({
    maxLength: MANUAL_LINK_LABEL_MAX_LENGTH,
    description: "Plain text. At most 120 UTF-16 code units before trimming.",
  });

export const ManualLinkId = z.uuid();
export const ManualLinkRevision = z.int().nonnegative().max(MAX_MANUAL_LINK_REVISION);
