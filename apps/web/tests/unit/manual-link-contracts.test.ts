import {
  CreatePullRequestLinkInput,
  CreateRepositoryLinkInput,
  RemoveManualLinkInput,
  UpdateRepositoryLinkInput,
} from "@devws/contracts";
import {
  ManualLinkLabel,
  PullRequestLinkUrl,
  RepositoryLinkUrl,
} from "@devws/contracts/manual-link-values";
import { describe, expect, it } from "vitest";

const key = "01890000-0000-7000-8000-0000000000a1";
const repo = "https://github.com/my-owner/re.po_name";
const pull = repo + "/pull/1";

describe("GitHub link addresses", () => {
  it("normalizes the exact origin, path slugs, plain outer spaces and one trailing slash", () => {
    expect(RepositoryLinkUrl.parse("  HTTPS://GitHub.COM/My-Owner/Re.Po_Name/  ")).toBe(repo);
    expect(PullRequestLinkUrl.parse(" https://github.com/My-Owner/Re.Po_Name/pull/1234/ ")).toBe(
      repo + "/pull/1234",
    );
    const managed = "https://github.com/owner_org/repo";
    expect(RepositoryLinkUrl.parse(managed)).toBe(managed);
    expect(PullRequestLinkUrl.parse(managed + "/pull/1")).toBe(managed + "/pull/1");
    expect(RepositoryLinkUrl.safeParse(pull).success).toBe(false);
    expect(PullRequestLinkUrl.safeParse(repo).success).toBe(false);
  });

  it.each([
    "http://github.com/owner/repo",
    "//github.com/owner/repo",
    "https://github.com./owner/repo",
    "https://github.com.example.com/owner/repo",
    "https://other.example.com/owner/repo",
    "https://gıthub.com/owner/repo",
    "https://github.com:443/owner/repo",
    "https://label@github.com/owner/repo",
    "https://github.com/o%77ner/repo",
    "https://github.com/owner/./repo",
    "https://github.com/owner/..",
    "https://github.com/owner/repo?tab=readme",
    "https://github.com/owner/repo#readme",
    "https://github.com/owner/re po",
    "https://github.com/owner/repo//",
    "https://github.com/owner/repo\\",
    "https://github.com/owner/repo\n",
    "\thttps://github.com/owner/repo",
    "https://github.com/owner/repo\u00a0",
  ])("rejects raw input before normalization: %j", (value) => {
    expect(RepositoryLinkUrl.safeParse(value).success).toBe(false);
  });

  it.each(["0", "01", "-1", "+1", "1.2", "1e2", "１２", "1/commits", "1#review", "1\r\n"])(
    "rejects a non-canonical pull-request number: %j",
    (number) => {
      expect(PullRequestLinkUrl.safeParse(repo + "/pull/" + number).success).toBe(false);
    },
  );

  it("checks raw length and keeps large pull-request numbers as strings", () => {
    const prefix = repo + "/pull/";
    const url = prefix + "9".repeat(512 - prefix.length);
    expect(PullRequestLinkUrl.parse(url)).toBe(url);
    expect(PullRequestLinkUrl.safeParse(" " + url).success).toBe(false);
    expect(RepositoryLinkUrl.safeParse(repo.padEnd(513, " ")).success).toBe(false);
  });
});

describe("manual link writes", () => {
  it("trims text, counts UTF-16 code units, and leaves label markup as text", () => {
    expect(ManualLinkLabel.parse("  <b>Label</b> ")).toBe("<b>Label</b>");
    expect(ManualLinkLabel.parse(" ")).toBeNull();
    expect(ManualLinkLabel.safeParse("🦊".repeat(60)).success).toBe(true);
    expect(ManualLinkLabel.safeParse("🦊".repeat(60) + " ").success).toBe(false);
    expect(ManualLinkLabel.safeParse("\u0000").success).toBe(false);
    expect(ManualLinkLabel.safeParse("\ud800").success).toBe(false);
  });

  it("checks typed URLs, keys, revisions and unknown request fields", () => {
    expect(CreateRepositoryLinkInput.parse({ url: repo, creationKey: key, label: null })).toEqual({
      url: repo,
      creationKey: key,
      label: null,
    });
    expect(CreateRepositoryLinkInput.safeParse({ url: pull, creationKey: key }).success).toBe(
      false,
    );
    expect(
      CreatePullRequestLinkInput.safeParse({ url: pull, creationKey: "invalid" }).success,
    ).toBe(false);
    expect(
      CreatePullRequestLinkInput.safeParse({ url: pull, creationKey: key, workspaceId: key })
        .success,
    ).toBe(false);
    expect(UpdateRepositoryLinkInput.safeParse({ url: repo, revision: 2147483648 }).success).toBe(
      false,
    );
    expect(RemoveManualLinkInput.safeParse({ revision: -1 }).success).toBe(false);
    expect(RemoveManualLinkInput.safeParse({ revision: 0, url: repo }).success).toBe(false);
  });
});
